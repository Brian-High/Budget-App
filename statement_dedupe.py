"""Cross-file de-duplication for statement imports.

Mirrors ``web/js/dedupe.js``. Two exports of one account must count each charge
once, while genuine repeats inside a single file (two $5 coffees on one day)
all survive.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, replace

from combine_statements import Transaction

SPECIFIC_LABEL_WORDS = (
    "quicksilver",
    "journey",
    "discover",
    "amex",
    "sapphire",
    "freedom",
    "venture",
    "savor",
    "blue cash",
)

ISSUER_LABELS = (
    "capital one",
    "chase",
    "citi",
    "bank of america",
    "wells fargo",
    "us bank",
    "barclays",
    "synchrony",
    "american express",
)

# Files need this many shared rows, and this share of the smaller file, to count
# as overlapping exports of one account when no card number is present.
OVERLAP_MIN_ROWS = 3
OVERLAP_SHARE = 0.5

_ISSUER_ONLY_LABELS = frozenset(ISSUER_LABELS)


def normalize_description(value: str | None) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().lower()


def normalize_last4(value: str | None) -> str:
    digits = re.sub(r"\D+", "", str(value or ""))
    return digits[-4:] if digits else ""


def transaction_match_key(row: Transaction) -> tuple[str, str, str]:
    """Date, amount, and description; the card label is left out so the same
    charge in a "Capital One" export and a "Quicksilver" export match."""
    return (
        str(row.transaction_date or "")[:10],
        row.amount,
        normalize_description(row.description),
    )


def account_label_score(label: str | None, *, explicit: bool = False) -> int:
    """Higher wins when one account has several labels (Quicksilver > Capital One)."""
    if explicit:
        return 1000
    text = str(label or "").strip().lower()
    if not text or text in {"account", "unknown"}:
        return 0
    if any(word in text for word in SPECIFIC_LABEL_WORDS):
        return 100
    if text in ISSUER_LABELS:
        return 10
    if re.fullmatch(r"\d{2,4}", text):
        return 5
    return 60


def is_specific_card_label(card: str | None) -> bool:
    """True when a label names a card rather than a bank or a filename."""
    text = str(card or "").strip().lower()
    if not text or text in {"account", "unknown"}:
        return False
    if text in _ISSUER_ONLY_LABELS:
        return False
    return any(word in text for word in SPECIFIC_LABEL_WORDS)


def card_identity(card: str | None, last4: str | None, account_kind: str = "") -> str:
    """The account a row belongs to, as far as "same card" goes.

    A card number wins outright. Without one, a specific card name still tells
    two files apart, while a bare issuer or a filename-derived label says
    nothing and lets the overlap tests decide.

    A bank account is never the same account as a card, even when the last four
    digits happen to match: "Checking ••3756" and a card ending 3756 are two
    different places for money to sit, so the kind is part of the identity.
    """
    kind = "bank:" if str(account_kind or "").strip() == "bank" else ""
    digits = normalize_last4(last4)
    if digits:
        return f"{kind}#{digits}"
    if not is_specific_card_label(card):
        return ""
    return f"{kind}name:{str(card).strip().lower()}"


def row_card_identity(row: Transaction) -> str:
    return card_identity(row.card, row.card_last4, row.account_kind)


def rows_overlap_count_matching_card(
    left: list[Transaction],
    right: list[Transaction],
) -> int:
    """Shared rows whose card identity does not contradict.

    A row that names no card matches anything, so a generic export still lines
    up with the card-named export of the same statement.
    """
    def bucket(rows: list[Transaction]) -> dict[tuple[str, str, str], dict[str, int]]:
        out: dict[tuple[str, str, str], dict[str, int]] = {}
        for row in rows:
            by_card = out.setdefault(transaction_match_key(row), {})
            identity = row_card_identity(row)
            by_card[identity] = by_card.get(identity, 0) + 1
        return out

    a = bucket(left)
    b = bucket(right)
    shared = 0
    for key, left_cards in a.items():
        right_cards = b.get(key)
        if not right_cards:
            continue
        left_named = [name for name in left_cards if name]
        right_named = [name for name in right_cards if name]
        if left_named and right_named and not any(name in right_cards for name in left_named):
            continue
        shared += min(sum(left_cards.values()), sum(right_cards.values()))
    return shared


def _key_counts(rows: list[Transaction]) -> dict[tuple[str, str, str], int]:
    counts: dict[tuple[str, str, str], int] = {}
    for row in rows:
        key = transaction_match_key(row)
        counts[key] = counts.get(key, 0) + 1
    return counts


def rows_overlap_count(left: list[Transaction], right: list[Transaction]) -> int:
    """Rows the two lists share, counting repeats (a multiset match)."""
    a = _key_counts(left)
    b = _key_counts(right)
    return sum(min(count, b[key]) for key, count in a.items() if key in b)


def _last4_sets(files: list["StatementFile"]) -> list[set[str]]:
    return [
        {normalize_last4(row.card_last4) for row in file.rows if normalize_last4(row.card_last4)}
        for file in files
    ]


def _file_card_identities(file: "StatementFile") -> set[str]:
    return {row_card_identity(row) for row in file.rows if row_card_identity(row)}


def _file_kinds(file: "StatementFile") -> set[str]:
    """The account kinds a file holds rows for. Empty means it holds none yet."""
    return {str(row.account_kind or "").strip() for row in file.rows if str(row.account_kind or "").strip()}


def _file_kinds_differ(left: "StatementFile", right: "StatementFile") -> bool:
    """True when the two files are definitely of different kinds (a card and a bank)."""
    a = _file_kinds(left)
    b = _file_kinds(right)
    if not a or not b:
        return False
    return not (a & b)


def _named_cards_disagree(left: "StatementFile", right: "StatementFile") -> bool:
    """True when both files name cards and no card is shared."""
    a = _file_card_identities(left)
    b = _file_card_identities(right)
    if not a or not b:
        return False
    return not (a & b)


def _find_root(parent: list[int], index: int) -> int:
    root = index
    while parent[root] != root:
        root = parent[root]
    walk = index
    while parent[walk] != walk:
        nxt = parent[walk]
        parent[walk] = root
        walk = nxt
    return root


def group_statement_files(files: list["StatementFile"]) -> list[list[int]]:
    """Group file indexes holding one account: shared card last-4, or a large
    share of exactly matching rows when a file has no card number."""
    parent = list(range(len(files)))
    last4 = _last4_sets(files)

    def union(left: int, right: int) -> None:
        a = _find_root(parent, left)
        b = _find_root(parent, right)
        if a != b:
            parent[b] = a

    for i in range(len(files)):
        for j in range(i + 1, len(files)):
            # Two files of different kinds are never one account, even when a
            # number matches: a checking account and a card ending 3756 are not
            # the same account.
            if _file_kinds_differ(files[i], files[j]):
                continue
            if last4[i] & last4[j]:
                union(i, j)
                continue
            # Two files that both name their cards are different cards unless a
            # number is shared, however similar one coincidental charge looks.
            if last4[i] and last4[j]:
                continue
            # Same rule for a card name with no number: "Amex" and "Journey" are
            # different cards, and an identical charge on both is not a duplicate.
            if _named_cards_disagree(files[i], files[j]):
                continue
            rows_a, rows_b = files[i].rows, files[j].rows
            small = min(len(rows_a), len(rows_b))
            if not small:
                continue
            shared = rows_overlap_count_matching_card(rows_a, rows_b)
            identical = shared == len(rows_a) == len(rows_b)
            if identical or (shared >= OVERLAP_MIN_ROWS and shared / small >= OVERLAP_SHARE):
                union(i, j)

    groups: dict[int, list[int]] = {}
    for index in range(len(files)):
        groups.setdefault(_find_root(parent, index), []).append(index)
    return list(groups.values())


def dominant_label(rows: list[Transaction]) -> str:
    counts: dict[str, int] = {}
    for row in rows:
        label = str(row.card or "").strip()
        if label:
            counts[label] = counts.get(label, 0) + 1
    if not counts:
        return ""
    return max(counts.items(), key=lambda item: (item[1], item[0]))[0]


def _relabel_group(files: list["StatementFile"], group: list[int]) -> None:
    scored = sorted(
        ((account_label_score(files[index].label, explicit=files[index].explicit), index) for index in group),
        key=lambda item: (-item[0], item[1]),
    )
    fallback = files[scored[0][1]].label if scored else "Account"
    per_last4: dict[str, tuple[int, str, int]] = {}
    for index in group:
        file = files[index]
        score = account_label_score(file.label, explicit=file.explicit)
        for row in file.rows:
            last4 = normalize_last4(row.card_last4)
            if not last4:
                continue
            current = per_last4.get(last4)
            if current is None or score > current[0] or (score == current[0] and index < current[2]):
                per_last4[last4] = (score, file.label, index)
    for index in group:
        file = files[index]
        relabeled = []
        for row in file.rows:
            last4 = normalize_last4(row.card_last4)
            chosen = per_last4.get(last4) if last4 else None
            card = (chosen[1] if chosen else fallback) or row.card
            relabeled.append(row if card == row.card else replace(row, card=card))
        file.rows = relabeled


def _split_by_card(entries: list[dict]) -> list[list[dict]]:
    """Split one key's rows into card-compatible clusters.

    Two charges that look identical but sit on different cards are different
    charges, so they must never cancel each other out. A row that says nothing
    about its card joins any cluster, so an export without a card column still
    matches the same charge from a file that has one.
    """
    parent = list(range(len(entries)))

    def find(index: int) -> int:
        while parent[index] != index:
            index = parent[index]
        return index

    def identity(entry: dict) -> str:
        return card_identity(entry["row"].card, entry["last4"], entry["row"].account_kind)

    for i in range(len(entries)):
        for j in range(i + 1, len(entries)):
            left = identity(entries[i])
            right = identity(entries[j])
            if not left or not right or left == right:
                a, b = find(i), find(j)
                if a != b:
                    parent[b] = a
    clusters: dict[int, list[dict]] = {}
    for index, entry in enumerate(entries):
        clusters.setdefault(find(index), []).append(entry)
    return list(clusters.values())


def _with_details(
    kept: Transaction,
    duplicate: Transaction | None,
    others: list[dict] | None = None,
) -> Transaction:
    """Fill a kept row's missing category/posted date/balance from its copies."""
    updates: dict[str, str] = {}
    if duplicate is not None:
        if not kept.category and duplicate.category:
            updates["category"] = duplicate.category
        if not kept.posted_date and duplicate.posted_date:
            updates["posted_date"] = duplicate.posted_date
    # A bank's running balance comes from whichever export of this account
    # carried it, even when the copy that won the dedupe had no balance column.
    if not kept.balance:
        for entry in others or []:
            balance = entry["row"].balance
            if balance:
                updates["balance"] = balance
                break
    return replace(kept, **updates) if updates else kept


def _sort_key(row: Transaction) -> tuple[str, str, str, str]:
    return (row.transaction_date, row.card, row.description, row.amount)


@dataclass
class StatementFile:
    name: str
    rows: list[Transaction]
    label: str = ""
    explicit: bool = False
    index: int = 0


@dataclass
class FileDedupeInfo:
    name: str
    label: str
    accounts: list[str] = field(default_factory=list)
    kept: int = 0
    skipped: int = 0
    duplicate_of: str = ""
    redundant: bool = False
    rows: list[Transaction] = field(default_factory=list)


@dataclass
class DedupeResult:
    transactions: list[Transaction]
    files: list[FileDedupeInfo]


def dedupe_statement_files(files: list[StatementFile]) -> DedupeResult:
    """Dedupe the parsed rows of every file, keeping intra-file repeats."""
    prepared = [
        StatementFile(
            name=str(file.name or ""),
            rows=list(file.rows or []),
            label=str(file.label or dominant_label(file.rows or []) or "Account"),
            explicit=bool(file.explicit),
            index=index,
        )
        for index, file in enumerate(files)
    ]
    groups = group_statement_files(prepared)
    for group in groups:
        _relabel_group(prepared, group)

    stats = {
        file.index: FileDedupeInfo(name=file.name, label=file.label) for file in prepared
    }
    merged: list[Transaction] = []

    for group in groups:
        ordered = sorted(
            group,
            key=lambda index: (
                -account_label_score(prepared[index].label, explicit=prepared[index].explicit),
                index,
            ),
        )
        rank = {index: position for position, index in enumerate(ordered)}
        group_rows = [row for index in group for row in prepared[index].rows]
        group_label = dominant_label(group_rows) or prepared[ordered[0]].label or "Account"
        for index in group:
            info = stats[index]
            info.label = group_label
            info.accounts = sorted({row.card for row in prepared[index].rows})
            if not info.accounts:
                info.accounts = [group_label]

        by_key: dict[tuple[str, str, str], list[dict]] = {}
        for index in ordered:
            for row in prepared[index].rows:
                by_key.setdefault(transaction_match_key(row), []).append(
                    {"row": row, "file_index": index, "last4": normalize_last4(row.card_last4)}
                )

        for entries in by_key.values():
            for cluster in _split_by_card(entries):
                counts: dict[int, int] = {}
                for entry in cluster:
                    counts[entry["file_index"]] = counts.get(entry["file_index"], 0) + 1
                # The file with the most copies of this charge is the one telling
                # the truth about how many times it happened; the rest repeat it.
                remaining = max(counts.values())
                files = sorted(counts, key=lambda index: rank[index])
                keep_by_file: dict[int, int] = {}
                for file_index in files:
                    kept = min(counts[file_index], remaining)
                    keep_by_file[file_index] = kept
                    remaining -= kept
                kept_rows: dict[int, list[Transaction]] = {}
                skipped_rows: dict[int, list[Transaction]] = {}
                for entry in cluster:
                    file_index = entry["file_index"]
                    limit = keep_by_file.get(file_index, 0)
                    bucket = kept_rows.setdefault(file_index, [])
                    if len(bucket) < limit:
                        bucket.append(entry["row"])
                    else:
                        skipped_rows.setdefault(file_index, []).append(entry["row"])
                for file_index in files:
                    info = stats[file_index]
                    kept = kept_rows.get(file_index, [])
                    skipped = skipped_rows.get(file_index, [])
                    for position, row in enumerate(kept):
                        merged_row = _with_details(
                            row,
                            skipped[position] if position < len(skipped) else None,
                            cluster,
                        )
                        info.kept += 1
                        info.rows.append(merged_row)
                        merged.append(merged_row)
                    for row in skipped[len(kept):]:
                        info.skipped += 1
                        if not info.duplicate_of:
                            other = next(
                                (
                                    index
                                    for index in files
                                    if index != file_index and keep_by_file.get(index, 0) > 0
                                ),
                                None,
                            )
                            info.duplicate_of = prepared[other].name if other is not None else ""

    result = sorted(stats.values(), key=lambda info: info.name)
    for info in result:
        info.redundant = info.skipped > 0 and info.kept == 0
    merged.sort(key=_sort_key)
    return DedupeResult(transactions=merged, files=result)


def rows_signature(rows: list[Transaction]) -> str:
    """Stable fingerprint of a file's parsed rows, used to spot a re-upload."""
    parts = [
        "\u0001".join(
            (
                str(row.transaction_date or "")[:10],
                row.amount,
                normalize_description(row.description),
                normalize_last4(row.card_last4),
                "bank" if str(row.account_kind or "") == "bank" else "",
            )
        )
        for row in rows
    ]
    parts.sort()
    return "\u0002".join(parts)
