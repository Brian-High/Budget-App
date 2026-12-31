#!/usr/bin/env python3
"""Flexible CSV import: named mappings assigned to files → combined transactions."""

from __future__ import annotations

import csv
import io
import json
import re
import shutil
from collections import Counter, defaultdict
from copy import deepcopy
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from combine_statements import (
    Transaction,
    dedupe_transactions,
    format_amount,
    infer_card_from_filename,
    parse_date,
    parse_money,
    write_combined,
)
from bank_accounts import (
    BANK,
    CARD,
    IN,
    OUT,
    bank_account_name,
    detect_account_kind,
    direction_for_amount,
    direction_from_type,
    first_last4,
    is_balance_header,
    mask_account_number,
    mask_csv_account_numbers,
)
from statement_dedupe import (
    StatementFile,
    dedupe_statement_files,
    dominant_label,
    rows_signature,
)

ROOT = Path(__file__).resolve().parent
DEFAULT_MAPPINGS_PATH = ROOT / "data" / "import_mappings.json"
DEFAULT_STATEMENTS = ROOT / "data" / "statements"
DEFAULT_COMBINED = ROOT / "data" / "combined_transactions.csv"

KNOWN_CARDS = ["Amex", "Discover", "Journey", "Quicksilver"]

TARGET_FIELDS = (
    "transaction_date",
    "posted_date",
    "description",
    "amount",
    "debit",
    "credit",
    "category",
    "card_last4",
    # Bank statements only: the running balance after the row, and the column
    # whose values (Debit/Credit) say which way the money went.
    "balance",
    "direction",
)

NONE_LABEL = "— none —"
STORE_VERSION = 2

# Silent Venmo rule (not exposed in UI): drop money paid *to* the user in this
# band (e.g. rent-like transfers). After invert_amount, paybacks are negative.
_VENMO_PAYBACK_EXCLUDE_MIN = 440.0
_VENMO_PAYBACK_EXCLUDE_MAX = 550.0


def _is_venmo_source(card: str = "", source_file: str = "") -> bool:
    blob = f"{card} {source_file}".lower()
    return "venmo" in blob


def should_drop_venmo_payback(amount: float, *, card: str = "", source_file: str = "") -> bool:
    """True if this is a Venmo inflow (payback) with |amount| in [$440, $550].

    Expects amount *after* invert_amount is applied: money you received is negative.
    """
    if not _is_venmo_source(card, source_file):
        return False
    if amount >= 0:
        # Not a payback under invert-on convention
        return False
    mag = abs(amount)
    return _VENMO_PAYBACK_EXCLUDE_MIN <= mag <= _VENMO_PAYBACK_EXCLUDE_MAX


@dataclass
class FileInfo:
    name: str
    path: Path
    headers: list[str]
    row_count: int
    fingerprint: str


@dataclass
class FileMapping:
    """Runtime mapping used to parse a single file."""

    card: str
    amount_mode: str  # "single" | "debit_credit"
    columns: dict[str, str | None]
    spend_only: bool = True
    enabled: bool = True
    fingerprint: str = ""
    # Venmo: money you send is negative; flip so outflows count as spend
    invert_amount: bool = False
    # "card" or "bank"; decides how the amount is read and whether deposits stay
    account_kind: str = CARD

    def to_dict(self) -> dict[str, Any]:
        return {
            "card": self.card,
            "amount_mode": self.amount_mode,
            "columns": self.columns,
            "spend_only": self.spend_only,
            "enabled": self.enabled,
            "fingerprint": self.fingerprint,
            "invert_amount": self.invert_amount,
            "account_kind": self.account_kind,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> FileMapping:
        cols = {k: data.get("columns", {}).get(k) for k in TARGET_FIELDS}
        return cls(
            card=(data.get("card") or "").strip() or "Unknown",
            amount_mode=data.get("amount_mode") or "single",
            columns=cols,
            spend_only=bool(data.get("spend_only", True)),
            enabled=bool(data.get("enabled", True)),
            fingerprint=data.get("fingerprint") or "",
            invert_amount=bool(data.get("invert_amount", False)),
            account_kind=data.get("account_kind") or CARD,
        )


@dataclass
class MappingDef:
    """Named column mapping that can apply to many files."""

    id: str
    label: str
    amount_mode: str
    columns: dict[str, str | None]
    spend_only: bool = True
    default_card: str | None = None
    files: list[str] = field(default_factory=list)
    file_cards: dict[str, str] = field(default_factory=dict)
    sample_file: str | None = None
    invert_amount: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "default_card": self.default_card,
            "amount_mode": self.amount_mode,
            "columns": self.columns,
            "spend_only": self.spend_only,
            "files": list(self.files),
            "file_cards": dict(self.file_cards),
            "sample_file": self.sample_file,
            "invert_amount": self.invert_amount,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any], fallback_id: str = "") -> MappingDef:
        mid = (data.get("id") or fallback_id or "mapping").strip()
        cols = {k: (data.get("columns") or {}).get(k) for k in TARGET_FIELDS}
        return cls(
            id=mid,
            label=(data.get("label") or mid).strip(),
            amount_mode=data.get("amount_mode") or "single",
            columns=cols,
            spend_only=bool(data.get("spend_only", True)),
            default_card=data.get("default_card"),
            files=list(data.get("files") or []),
            file_cards={str(k): str(v) for k, v in (data.get("file_cards") or {}).items()},
            sample_file=data.get("sample_file"),
            invert_amount=bool(data.get("invert_amount", False)),
        )


@dataclass
class MappingsStore:
    version: int = STORE_VERSION
    mappings: dict[str, MappingDef] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "mappings": {k: v.to_dict() for k, v in self.mappings.items()},
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> MappingsStore:
        version = int(data.get("version") or 1)
        if version < 2 and "files" in data and "mappings" not in data:
            return migrate_v1_to_v2(data)
        mappings = {
            mid: MappingDef.from_dict(raw, fallback_id=mid)
            for mid, raw in (data.get("mappings") or {}).items()
        }
        return cls(version=STORE_VERSION, mappings=mappings)

    def file_to_mapping_id(self) -> dict[str, str]:
        out: dict[str, str] = {}
        for mid, m in self.mappings.items():
            for fname in m.files:
                out[fname] = mid
        return out

    def get_mapping_for_file(self, filename: str) -> MappingDef | None:
        for m in self.mappings.values():
            if filename in m.files:
                return m
        return None

    def unassign_file(self, filename: str) -> None:
        for m in self.mappings.values():
            if filename in m.files:
                m.files = [f for f in m.files if f != filename]
                m.file_cards.pop(filename, None)

    def assign_files(
        self,
        mapping_id: str,
        filenames: list[str],
        *,
        file_cards: dict[str, str] | None = None,
    ) -> None:
        """Set this mapping's file list; move files off other mappings."""
        m = self.mappings[mapping_id]
        file_cards = file_cards or {}
        # Remove from others
        for fname in filenames:
            self.unassign_file(fname)
        # Drop files no longer selected
        for fname in list(m.files):
            if fname not in filenames:
                m.files.remove(fname)
                m.file_cards.pop(fname, None)
        m.files = list(filenames)
        for fname, card in file_cards.items():
            if fname in m.files and card:
                m.file_cards[fname] = card
        # Prune file_cards for removed files
        m.file_cards = {k: v for k, v in m.file_cards.items() if k in m.files}


def fingerprint_headers(headers: list[str] | None) -> str:
    cleaned = [h.strip() for h in (headers or []) if h and h.strip()]
    return "|".join(cleaned)


def short_fingerprint(fp: str, max_len: int = 48) -> str:
    if len(fp) <= max_len:
        return fp
    return fp[: max_len - 1] + "…"


def slugify(label: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "_", (label or "").strip().lower()).strip("_")
    return s or "mapping"


def unique_mapping_id(store: MappingsStore, label: str) -> str:
    base = slugify(label)
    if base not in store.mappings:
        return base
    i = 2
    while f"{base}_{i}" in store.mappings:
        i += 1
    return f"{base}_{i}"


def empty_columns() -> dict[str, str | None]:
    return {k: None for k in TARGET_FIELDS}


def strip_leading_blank_lines(text: str) -> str:
    """Remove blank lines before the first non-empty line (header row)."""
    lines = text.splitlines(keepends=True)
    i = 0
    while i < len(lines) and lines[i].strip() == "":
        i += 1
    return "".join(lines[i:])


def dict_reader_from_text(text: str) -> csv.DictReader:
    """Parse statement CSV text, skipping a leading blank line and stripping headers."""
    cleaned = strip_leading_blank_lines(text)
    reader = csv.DictReader(io.StringIO(cleaned))
    if reader.fieldnames:
        reader.fieldnames = [
            h.strip() if isinstance(h, str) else h for h in reader.fieldnames
        ]
    return reader


def open_statement_csv(path: Path) -> csv.DictReader:
    """Open a statement CSV, skipping leading blank lines so headers parse.

    Some bank exports start with an empty line; csv.DictReader would then
    treat that as the header and produce empty/wrong columns.
    """
    path = Path(path)
    raw = path.read_text(encoding="utf-8-sig")
    return dict_reader_from_text(raw)


def decode_csv_bytes(data: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")


def _csv_delimiter(text: str) -> str:
    """Comma, tab, or semicolon, whichever the top of the file uses most.

    Some bank exports (Capital One 360 among them) are tab-separated.
    """
    sample = "\n".join(text.splitlines()[:40])
    tabs = sample.count("\t")
    semis = sample.count(";")
    commas = sample.count(",")
    if tabs > commas and tabs >= semis:
        return "\t"
    return ";" if semis > commas else ","


def _looks_like_header(cells: list[str]) -> bool:
    """True when this row is column names, not a title or a transaction."""
    lows = [c.lower().strip() for c in cells if c and c.strip()]
    if len(lows) < 2:
        return False
    has_date = any("date" in low or low in {"posted", "posting"} for low in lows)
    has_amount = any(
        "balance" not in low
        and "due" not in low
        and any(
            token in low
            for token in ("amount", "debit", "credit", "withdrawal", "deposit", "charge")
        )
        for low in lows
    )
    return has_date and has_amount


def read_statement_dicts(text: str) -> tuple[list[str], list[dict[str, str]]]:
    """Return (headers, data rows).

    Skips a title or blank lines above the real header, and uses ';' when the
    file is not comma-separated.
    """
    delimiter = _csv_delimiter(text)
    table = list(csv.reader(io.StringIO(text), delimiter=delimiter))
    start = 0
    while start < len(table) and not any(cell.strip() for cell in table[start] if cell):
        start += 1
    if start >= len(table):
        return [], []

    header_idx = start
    for index, row in enumerate(table[start : start + 30], start):
        if _looks_like_header([cell.strip() for cell in row]):
            header_idx = index
            break

    header_cells = [cell.strip() for cell in table[header_idx]]
    headers = [cell for cell in header_cells if cell]
    rows: list[dict[str, str]] = []
    for raw in table[header_idx + 1 :]:
        if not any(cell.strip() for cell in raw if cell):
            continue
        item: dict[str, str] = {}
        for index, header in enumerate(header_cells):
            if not header:
                continue
            # Only the surrounding whitespace goes: a tab-separated export pads
            # its columns with runs of spaces, and a description's own spacing
            # is the bank's.
            item[header] = raw[index].strip() if index < len(raw) else ""
        rows.append(item)
    return headers, rows


def list_statement_files(directory: Path) -> list[FileInfo]:
    directory = Path(directory)
    if not directory.is_dir():
        return []
    out: list[FileInfo] = []
    for path in sorted(directory.glob("*.csv")):
        if not path.is_file():
            continue
        try:
            reader = open_statement_csv(path)
            headers = [
                h.strip()
                for h in (reader.fieldnames or [])
                if h is not None and str(h).strip()
            ]
            # Count non-empty data rows only
            row_count = 0
            for row in reader:
                if any((v or "").strip() for v in row.values()):
                    row_count += 1
        except OSError:
            continue
        out.append(
            FileInfo(
                name=path.name,
                path=path,
                headers=headers,
                row_count=row_count,
                fingerprint=fingerprint_headers(headers),
            )
        )
    return out


def _header_pairs(headers: list[str]) -> list[tuple[str, str]]:
    return [(h, h.lower().strip()) for h in headers if h and str(h).strip()]


def _first_header(pairs: list[tuple[str, str]], pred) -> str | None:
    for header, low in pairs:
        if pred(low):
            return header
    return None


def _is_transaction_date(low: str) -> bool:
    if "balance" in low or "due" in low or "post" in low:
        return False
    if ("trans" in low and "date" in low) or "booking" in low:
        return True
    if low in {"date", "purchase date", "transaction date", "trans date", "trans. date"}:
        return True
    return low.endswith(" date")


def _is_posted_date(low: str) -> bool:
    if low in {"posted", "post date", "posted date", "posting date"}:
        return True
    return "post" in low and "date" in low


def _find_amount_pair(pairs: list[tuple[str, str]]) -> tuple[str | None, str | None]:
    """Return (spend column, payment column) when the header has a pair."""
    specs = (
        ("debit", "credit"),
        ("withdrawal", "deposit"),
        ("money out", "money in"),
    )
    for spend_word, payment_word in specs:
        spend = _first_header(
            pairs,
            lambda low, word=spend_word: word in low and "balance" not in low,
        )
        payment = _first_header(
            pairs,
            lambda low, word=payment_word: word in low
            and "balance" not in low
            and "credit card" not in low,
        )
        if spend and payment:
            return spend, payment
    return None, None


def suggest_columns(
    headers: list[str],
) -> tuple[str, dict[str, str | None]]:
    """Return (amount_mode, columns) from header words. No bank-specific layout."""
    cols = empty_columns()
    pairs = _header_pairs(headers)

    spend_col, payment_col = _find_amount_pair(pairs)
    if spend_col or payment_col:
        amount_mode = "debit_credit"
        cols["debit"] = spend_col
        cols["credit"] = payment_col
    else:
        amount_mode = "single"
        amount = _first_header(
            pairs, lambda low: "balance" not in low and re.search(r"\bamount\b", low) is not None
        )
        if amount is None:
            amount = _first_header(
                pairs,
                lambda low: "balance" not in low
                and "due" not in low
                and re.search(r"\bcharges?\b", low) is not None,
            )
        cols["amount"] = amount

    trans = _first_header(pairs, _is_transaction_date)
    posted = _first_header(pairs, _is_posted_date)
    if trans is None:
        trans = posted
        posted = None
    elif trans == posted:
        posted = None
    cols["transaction_date"] = trans
    cols["posted_date"] = posted

    description_tests = (
        lambda low: "description" in low,
        lambda low: "merchant" in low,
        lambda low: "memo" in low or "payee" in low,
        lambda low: "narrative" in low,
        lambda low: "appears on your statement" in low,
        lambda low: low == "details",
        lambda low: (low == "name" or low.endswith(" name"))
        and "cardholder" not in low
        and "account" not in low,
    )
    for test in description_tests:
        found = _first_header(pairs, test)
        if found:
            cols["description"] = found
            break

    cols["category"] = _first_header(pairs, lambda low: "categor" in low)
    cols["card_last4"] = _first_header(
        pairs,
        lambda low: "account number" in low
        or "card no" in low
        or "card number" in low
        or (
            "card" in low
            and any(token in low for token in ("no", "number", "last", "num"))
        ),
    )
    # A running balance is what makes a bank file a bank file, so it is found
    # here too; a statement total ("Balance Due") is not one.
    cols["balance"] = _first_header(pairs, is_balance_header)
    cols["direction"] = _first_header(
        pairs, lambda low: low in {"type", "transaction type"}
    )
    return amount_mode, cols


def suggest_mapping(
    headers: list[str],
    *,
    filename: str = "",
    profiles: dict[str, dict[str, Any]] | None = None,
) -> FileMapping:
    """Legacy-compatible suggestion → FileMapping (for preview)."""
    del profiles  # unused in v2
    fp = fingerprint_headers(headers)
    card = infer_card_from_filename(Path(filename)) or "Unknown"
    amount_mode, cols = suggest_columns(headers)
    # Which kind of statement this is decides whether its deposits stay, so it is
    # worked out here too rather than assuming a card.
    account_kind, _reason = detect_account_kind(headers=headers)
    bank = account_kind == BANK
    return FileMapping(
        card=card,
        amount_mode=amount_mode,
        columns=cols,
        spend_only=False if bank else True,
        enabled=True,
        fingerprint=fp,
        account_kind=BANK if bank else CARD,
    )


def mapping_is_complete(mapping: FileMapping | MappingDef) -> bool:
    cols = mapping.columns
    if not cols.get("transaction_date") or not cols.get("description"):
        return False
    if mapping.amount_mode == "single":
        return bool(cols.get("amount"))
    if mapping.amount_mode == "debit_credit":
        return bool(cols.get("debit") or cols.get("credit"))
    return False


def mapping_def_is_complete(m: MappingDef) -> bool:
    return mapping_is_complete(m)


def file_mapping_from_def(mdef: MappingDef, filename: str) -> FileMapping:
    card = (
        mdef.file_cards.get(filename)
        or mdef.default_card
        or infer_card_from_filename(Path(filename))
        or "Unknown"
    )
    return FileMapping(
        card=card,
        amount_mode=mdef.amount_mode,
        columns=dict(mdef.columns),
        spend_only=mdef.spend_only,
        enabled=True,
        fingerprint="",
        invert_amount=mdef.invert_amount,
    )


def migrate_v1_to_v2(data: dict[str, Any]) -> MappingsStore:
    """Group v1 per-file maps into named mappings by columns+mode."""
    files_raw: dict[str, Any] = data.get("files") or {}
    groups: dict[tuple[Any, ...], list[tuple[str, dict]]] = defaultdict(list)

    for fname, raw in files_raw.items():
        cols = raw.get("columns") or {}
        mode = raw.get("amount_mode") or "single"
        key = (
            mode,
            tuple(sorted((k, cols.get(k)) for k in TARGET_FIELDS)),
            bool(raw.get("spend_only", True)),
        )
        groups[key].append((fname, raw))

    store = MappingsStore(version=STORE_VERSION)
    for key, members in groups.items():
        mode, _colkey, spend_only = key
        cards = [raw.get("card") or "Unknown" for _, raw in members]
        majority = Counter(cards).most_common(1)[0][0]
        # Label heuristics
        labels_from_card = {
            "Amex": "Amex",
            "Discover": "Discover",
            "Journey": "Capital One",
            "Quicksilver": "Capital One",
        }
        if all(c in ("Journey", "Quicksilver") for c in cards):
            label = "Capital One"
        elif len(set(cards)) == 1:
            label = labels_from_card.get(majority, majority)
        else:
            label = labels_from_card.get(majority, f"{majority} format")

        mid = unique_mapping_id(store, label)
        cols = {k: members[0][1].get("columns", {}).get(k) for k in TARGET_FIELDS}
        file_cards = {
            fname: (raw.get("card") or majority)
            for fname, raw in members
            if raw.get("enabled", True) or True
        }
        filenames = [fname for fname, raw in members if raw.get("enabled", True)]
        # Keep empty files assigned if they had a mapping
        if not filenames:
            filenames = [fname for fname, _ in members]

        mdef = MappingDef(
            id=mid,
            label=label if mid == slugify(label) else f"{label} ({mid})",
            amount_mode=mode,
            columns=cols,
            spend_only=spend_only,
            default_card=majority if len(set(cards)) == 1 else None,
            files=filenames,
            file_cards={
                f: file_cards[f]
                for f in filenames
                if file_cards.get(f) and file_cards[f] != (majority if len(set(cards)) == 1 else None)
            },
            sample_file=filenames[0] if filenames else None,
        )
        # Always keep per-file cards when cards differ
        if len(set(cards)) > 1:
            mdef.file_cards = {f: file_cards[f] for f in filenames}
            mdef.default_card = None
        else:
            mdef.file_cards = {}
            mdef.default_card = majority

        # Fix label collision display
        mdef.label = label
        mdef.id = mid
        store.mappings[mid] = mdef

    return store


def load_mappings(path: Path | None = None) -> MappingsStore:
    path = path or DEFAULT_MAPPINGS_PATH
    if not path.is_file():
        return MappingsStore()
    with path.open(encoding="utf-8") as f:
        data = json.load(f)
    version = int(data.get("version") or 1)
    if version < 2 and "files" in data:
        bak = path.with_suffix(".v1.bak.json")
        if not bak.is_file():
            shutil.copy2(path, bak)
        store = migrate_v1_to_v2(data)
        save_mappings(store, path)
        return store
    return MappingsStore.from_dict(data)


def save_mappings(store: MappingsStore, path: Path | None = None) -> None:
    path = path or DEFAULT_MAPPINGS_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    store.version = STORE_VERSION
    with path.open("w", encoding="utf-8") as f:
        json.dump(store.to_dict(), f, indent=2)
        f.write("\n")


def _col(raw: dict[str, str], name: str | None) -> str:
    if not name:
        return ""
    return (raw.get(name) or "").strip()


def parse_dicts_with_mapping(
    raw_rows,
    mapping: FileMapping,
    source_file: str,
    *,
    limit: int | None = None,
    apply_spend_only: bool | None = None,
    drop_venmo_paybacks: bool = True,
) -> tuple[list[Transaction], dict[str, int]]:
    spend_only = mapping.spend_only if apply_spend_only is None else apply_spend_only
    stats = {"read": 0, "parsed": 0, "skipped": 0, "spend_filtered": 0}
    rows: list[Transaction] = []

    for raw in raw_rows:
        if limit is not None and stats["read"] >= limit:
            break
        if not any((v or "").strip() for v in raw.values() if v is not None):
            continue
        stats["read"] += 1
        normalized = {
            (k.strip() if isinstance(k, str) else k): v
            for k, v in raw.items()
            if k is not None
        }
        try:
            tx = _row_to_transaction(normalized, mapping, source_file)
        except (ValueError, TypeError):
            stats["skipped"] += 1
            continue
        if tx is None:
            stats["skipped"] += 1
            continue
        if drop_venmo_paybacks and should_drop_venmo_payback(
            float(tx.amount), card=tx.card, source_file=source_file
        ):
            stats["skipped"] += 1
            continue
        stats["parsed"] += 1
        if spend_only and float(tx.amount) <= 0:
            stats["spend_filtered"] += 1
            continue
        rows.append(tx)
    return rows, stats


def parse_file_with_mapping(
    path: Path,
    mapping: FileMapping,
    *,
    limit: int | None = None,
    apply_spend_only: bool | None = None,
    drop_venmo_paybacks: bool = True,
) -> tuple[list[Transaction], dict[str, int]]:
    reader = open_statement_csv(path)
    return parse_dicts_with_mapping(
        reader,
        mapping,
        path.name,
        limit=limit,
        apply_spend_only=apply_spend_only,
        drop_venmo_paybacks=drop_venmo_paybacks,
    )


_FILENAME_NOISE = {
    "export",
    "exports",
    "transaction",
    "transactions",
    "statement",
    "statements",
    "download",
    "activity",
    "recent",
    "last",
    "month",
    "months",
    "csv",
    "ofx",
    "qfx",
    "account",
    "accounts",
    "history",
}


def account_name_from_filename(filename: str) -> str | None:
    """Turn ``2024 08-12 Journey.csv`` into ``Journey``.

    Dates and generic words (export, statement, download) are dropped. Returns
    None when nothing specific is left.
    """
    text = re.sub(r"[_\-]+", " ", Path(filename).stem)
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", text)
    text = re.sub(r"([A-Za-z])(\d)", r"\1 \2", text)
    text = re.sub(r"(\d)([A-Za-z])", r"\1 \2", text)
    text = re.sub(r"\b20\d{2}(?:\d{4})?\b", " ", text)
    text = re.sub(r"\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b", " ", text)
    words = []
    for word in text.split():
        if word.isdigit() or word.lower() in _FILENAME_NOISE:
            continue
        words.append(word)
    if not words:
        return None
    name = " ".join(words)
    return name.title() if name.islower() else name


def _header_lows(headers: list[str] | None) -> list[str]:
    return [str(header or "").lower().strip() for header in (headers or []) if str(header or "").strip()]


def _title_preamble(text: str) -> str:
    kept: list[str] = []
    for line in (text or "").splitlines()[:30]:
        cells = [cell.strip() for cell in line.split(",")]
        if _looks_like_header(cells):
            break
        kept.append(line)
    return "\n".join(kept).lower()


def infer_account_from_headers(headers: list[str] | None, text: str = "") -> str | None:
    """Guess the card issuer from column names, then from a title above the header."""
    lows = _header_lows(headers)
    has = lows.__contains__
    has_part = lambda part: any(part in header for header in lows)

    if (
        has_part("appears on your statement")
        or has("card member")
        or has("account #")
        or has("account#")
    ):
        return "Amex"
    if has("trans. date") and has("post date"):
        return "Discover"
    if (
        has("card no.")
        or has("card no")
        or has("card number")
        or has_part("card no")
    ) and (has("debit") or has("credit") or has_part("debit") or has_part("credit")):
        return "Capital One"
    if has("transaction date") and has("post date") and has("type") and has("memo"):
        return "Chase"
    if (
        has("date")
        and has("description")
        and has("amount")
        and not has("trans. date")
        and not has("transaction date")
    ):
        return "Amex"

    blob = _title_preamble(text)
    if "american express" in blob or re.search(r"\bamex\b", blob):
        return "Amex"
    if "discover" in blob:
        return "Discover"
    if "capital one" in blob:
        return "Capital One"
    if re.search(r"\bchase\b", blob):
        return "Chase"
    return None


def account_name_for_file(filename: str, headers: list[str] | None, text: str = "") -> str | None:
    return account_name_from_filename(filename) or infer_account_from_headers(headers, text)


def describe_columns(mapping: FileMapping) -> str:
    """Short 'Header → role' list for the statements page."""
    labels = (
        ("transaction_date", "date"),
        ("posted_date", "posted"),
        ("description", "description"),
        ("amount", "amount"),
        ("debit", "debit"),
        ("credit", "credit"),
        ("category", "category"),
        ("card_last4", "last 4"),
        ("balance", "balance"),
        ("direction", "type"),
    )
    parts = [
        f"{mapping.columns[key]} → {label}"
        for key, label in labels
        if mapping.columns.get(key)
    ]
    if mapping.invert_amount:
        parts.append("sign flipped")
    return ", ".join(parts)


def _guess_mapping(
    headers: list[str],
    filename: str,
    text: str = "",
    account_kind: str = CARD,
) -> FileMapping:
    amount_mode, columns = suggest_columns(headers)
    bank = account_kind == BANK
    return FileMapping(
        card=account_name_for_file(filename, headers, text) or "",
        amount_mode=amount_mode,
        columns=columns,
        # A bank statement keeps its deposits, so "spend only" would drop half.
        spend_only=False if bank else True,
        invert_amount=False,
        account_kind=BANK if bank else CARD,
    )


_CREDIT_TYPE_WORDS = ("credit", "payment", "refund", "deposit", "return")


def _type_column(headers: list[str]) -> str | None:
    for header in headers:
        low = header.lower().strip()
        if low in {"type", "transaction type"}:
            return header
    return None


def _negate_unsigned_credits(
    rows: list[dict[str, str]],
    headers: list[str],
    amount_col: str | None,
) -> list[dict[str, str]]:
    """Flip payment rows when every amount is positive and a Type column says so.

    Banks that already store purchases as negative are left alone.
    """
    if not amount_col:
        return rows
    type_col = _type_column(headers)
    if type_col is None:
        return rows
    amounts = [
        parsed
        for row in rows
        if (parsed := parse_money(_col(row, amount_col))) is not None
    ]
    if not amounts or any(amount < 0 for amount in amounts):
        return rows
    types = {(row.get(type_col) or "").strip().lower() for row in rows}
    has_credit = any(any(word in value for word in _CREDIT_TYPE_WORDS) for value in types)
    has_spend = any(
        value and not any(word in value for word in _CREDIT_TYPE_WORDS) for value in types
    )
    if not has_credit or not has_spend:
        return rows
    adjusted: list[dict[str, str]] = []
    for row in rows:
        value = (row.get(type_col) or "").lower()
        if any(word in value for word in _CREDIT_TYPE_WORDS):
            amount = parse_money(_col(row, amount_col))
            if amount is not None and amount > 0:
                row = dict(row)
                row[amount_col] = format_amount(-amount)
        adjusted.append(row)
    return adjusted


def _mostly_negative(rows: list[Transaction]) -> bool:
    """True when purchases are stored as negatives.

    Compare row counts, not dollars. A credit-card payment is one large
    negative row, so dollar totals are a coin flip even when purchases are
    the positive rows.
    """
    positive = sum(1 for row in rows if float(row.amount) > 0)
    negative = sum(1 for row in rows if float(row.amount) < 0)
    return negative > positive


@dataclass
class FileImportReport:
    name: str
    status: str  # recognized, unrecognized, empty, error
    accounts: list[str]
    rows_kept: int
    headers: list[str]
    message: str = ""
    manual: bool = False
    columns_used: str = ""
    mapping: FileMapping | None = None
    duplicate_rows: int = 0
    duplicate_of: str = ""
    redundant: bool = False
    rows_signature: str = ""
    account_kind: str = CARD
    account_last4: str = ""


@dataclass
class ImportResult:
    transactions: list[Transaction]
    reports: list[FileImportReport]
    stats: dict[str, int]


def _label_rows(
    rows: list[Transaction],
    *,
    filename: str,
    last4_names: dict[str, str],
    headers: list[str] | None = None,
    text: str = "",
) -> list[Transaction]:
    """Pick an account name from the filename or headers, else the last 4.

    A file with no name of its own reuses the name already learned for that
    same last 4, so an unnamed download does not become a second account.
    """
    named = account_name_for_file(filename, headers, text)
    labeled: list[Transaction] = []
    for row in rows:
        last4 = mask_account_number(row.card_last4)
        if named:
            card = named
        elif last4 and last4 in last4_names:
            card = last4_names[last4]
        elif last4:
            card = last4
        else:
            card = "Account"
        labeled.append(replace(row, card=card, card_last4=last4))
    return labeled


def _parse_guess(
    rows: list[dict[str, str]],
    headers: list[str],
    mapping: FileMapping,
    source_file: str,
) -> tuple[list[Transaction], FileMapping]:
    """Parse with the guessed columns, flipping the sign when purchases are negative."""
    bank = mapping.account_kind == BANK
    prepared = rows
    if not bank and mapping.amount_mode == "single":
        prepared = _negate_unsigned_credits(rows, headers, mapping.columns.get("amount"))
    # A bank statement is imported whole: the deposits are half the point of it,
    # and the direction on each row is what says which is which.
    parsed, _stats = parse_dicts_with_mapping(
        prepared,
        mapping,
        source_file,
        apply_spend_only=False,
        drop_venmo_paybacks=False,
    )
    # A card file whose purchases are written as negatives is flipped as a whole.
    # A bank file's sign is per row (a deposit next to a withdrawal), so its
    # direction already handles it and flipping would invert the deposits.
    if not bank and mapping.amount_mode == "single" and _mostly_negative(parsed):
        mapping = replace(mapping, invert_amount=True)
        parsed, _stats = parse_dicts_with_mapping(
            prepared,
            mapping,
            source_file,
            apply_spend_only=False,
            drop_venmo_paybacks=False,
        )
    # Credits stay. A refund is part of the month it landed in: dropping it
    # leaves a $42 purchase and its $42 return reading as $42 of spending.
    # Payments and transfers are handled by the "not spending" prompt instead.
    return parsed, mapping


def import_statement_files(
    files: list[tuple[str, bytes]],
    overrides: dict[str, FileMapping] | None = None,
) -> ImportResult:
    """Parse uploaded statement CSVs. Nothing is written to disk.

    Columns are guessed from the header. ``overrides`` is a visitor's answer
    from the column dialog. The personal Venmo payback exclusion is not applied.
    """
    overrides = overrides or {}
    reports: list[FileImportReport] = []
    auto_parsed: list[tuple[str, list[Transaction], FileMapping, list[str], str]] = []
    manual_files: list[tuple[str, list[Transaction], FileMapping]] = []

    for name, data in files:
        try:
            # Masked before anything else touches the file: the last four digits
            # are all that is parsed, and all that a saved copy would hold.
            text = mask_csv_account_numbers(decode_csv_bytes(data))
            headers, dicts = read_statement_dicts(text)
        except Exception as exc:  # noqa: BLE001
            reports.append(
                FileImportReport(
                    name=name,
                    status="error",
                    accounts=[],
                    rows_kept=0,
                    headers=[],
                    message=str(exc),
                )
            )
            continue

        nonempty = [
            row
            for row in dicts
            if any((v or "").strip() for v in row.values() if isinstance(v, str) or v)
        ]
        if not nonempty:
            reports.append(
                FileImportReport(
                    name=name,
                    status="empty",
                    accounts=[],
                    rows_kept=0,
                    headers=headers,
                    message="No transactions in this file.",
                )
            )
            continue

        override = overrides.get(name)
        if override is not None and mapping_is_complete(override):
            parsed, _stats = parse_dicts_with_mapping(
                nonempty,
                override,
                name,
                drop_venmo_paybacks=False,
                apply_spend_only=False if override.account_kind == BANK else None,
            )
            account = (override.card or "").strip() or (
                bank_account_name(
                    account_name_for_file(name, headers, text), first_last4(parsed)
                )
                if override.account_kind == BANK
                else "Account"
            )
            parsed = [replace(row, card=account) for row in parsed]
            manual_files.append((name, parsed, override))
            continue

        # Which kind of statement this is decides how the amount is read, so it
        # is worked out before the columns are turned into a mapping.
        account_kind, _reason = detect_account_kind(headers=headers, rows=nonempty)
        guess = _guess_mapping(headers, name, text, account_kind)
        if not mapping_is_complete(guess):
            reports.append(
                FileImportReport(
                    name=name,
                    status="unrecognized",
                    accounts=[],
                    rows_kept=0,
                    headers=headers,
                    message="Choose which column is the date, the description, and the amount.",
                    columns_used=describe_columns(guess),
                    mapping=guess,
                )
            )
            continue

        kept, guess = _parse_guess(nonempty, headers, guess, name)
        if not kept:
            reports.append(
                FileImportReport(
                    name=name,
                    status="unrecognized",
                    accounts=[],
                    rows_kept=0,
                    headers=headers,
                    message=(
                        "No transactions were found with this guess. Choose the date, description, and amount columns."
                        if guess.account_kind == BANK
                        else "No spending was found with this guess. Choose the date, description, and amount columns."
                    ),
                    columns_used=describe_columns(guess),
                    mapping=guess,
                )
            )
            continue
        auto_parsed.append((name, kept, guess, headers, text))

    last4_names: dict[str, str] = {}
    for filename, parsed, _guess, file_headers, file_text in auto_parsed:
        named = account_name_for_file(filename, file_headers, file_text)
        if not named:
            continue
        for row in parsed:
            last4 = (row.card_last4 or "").strip()
            if last4 and last4 not in last4_names:
                last4_names[last4] = named

    parsed_files: list[StatementFile] = []
    report_by_file: dict[str, FileImportReport] = {}
    for filename, parsed, guess, file_headers, file_text in auto_parsed:
        bank = guess.account_kind == BANK
        base = account_name_for_file(filename, file_headers, file_text)
        if bank:
            # A bank account is named like a card, plus its last four digits, so
            # two accounts at the same bank never share one label.
            label = bank_account_name(base, first_last4(parsed))
            labeled = [replace(row, card=label) for row in parsed]
        else:
            labeled = _label_rows(
                parsed,
                filename=filename,
                last4_names=last4_names,
                headers=file_headers,
                text=file_text,
            )
            label = base or dominant_label(labeled) or "Account"
        parsed_files.append(
            StatementFile(
                name=filename,
                rows=labeled,
                label=label,
                explicit=False,
            )
        )
        report_by_file[filename] = FileImportReport(
            name=filename,
            status="recognized",
            accounts=sorted({row.card for row in labeled}),
            rows_kept=len(labeled),
            headers=file_headers,
            columns_used=describe_columns(guess),
            mapping=guess,
            account_kind=BANK if bank else CARD,
            account_last4=first_last4(labeled),
        )
    for filename, parsed, override in manual_files:
        parsed_files.append(
            StatementFile(
                name=filename,
                rows=parsed,
                label=(override.card or "").strip() or "Account",
                explicit=True,
            )
        )
        report_by_file[filename] = FileImportReport(
            name=filename,
            status="recognized",
            accounts=[(override.card or "").strip() or "Account"],
            rows_kept=len(parsed),
            headers=[],
            manual=True,
            columns_used=describe_columns(override),
            mapping=override,
            account_kind=BANK if override.account_kind == BANK else CARD,
            account_last4=first_last4(parsed),
        )

    for file in parsed_files:
        if not file.label:
            file.label = dominant_label(file.rows) or "Account"

    deduped = dedupe_statement_files(parsed_files)
    info_by_file = {info.name: info for info in deduped.files}
    for filename, report in report_by_file.items():
        info = info_by_file.get(filename)
        if info is None:
            continue
        report.accounts = info.accounts or report.accounts
        report.rows_kept = info.kept
        report.duplicate_rows = info.skipped
        report.duplicate_of = info.duplicate_of
        report.redundant = info.redundant
        report.rows_signature = rows_signature(next(f.rows for f in parsed_files if f.name == filename))
        reports.append(report)

    # Reports were appended as each file was read, then guessed files at the end.
    order = {file_name: index for index, (file_name, _data) in enumerate(files)}
    reports.sort(key=lambda report: order.get(report.name, len(order)))

    before = sum(len(file.rows) for file in parsed_files)
    stats = {
        "files": len(files),
        "recognized": sum(1 for report in reports if report.status == "recognized"),
        "unrecognized": sum(1 for report in reports if report.status == "unrecognized"),
        "empty": sum(1 for report in reports if report.status == "empty"),
        "errors": sum(1 for report in reports if report.status == "error"),
        "rows_kept": before,
        "duplicates_removed": before - len(deduped.transactions),
        "redundant_files": sum(1 for info in deduped.files if info.redundant),
        "final": len(deduped.transactions),
    }
    return ImportResult(transactions=deduped.transactions, reports=reports, stats=stats)


def _row_to_transaction(
    raw: dict[str, str],
    mapping: FileMapping,
    source_file: str,
) -> Transaction | None:
    cols = mapping.columns
    date_raw = _col(raw, cols.get("transaction_date"))
    if not date_raw:
        return None
    try:
        transaction_date = parse_date(date_raw)
    except ValueError:
        return None

    posted_raw = _col(raw, cols.get("posted_date"))
    posted_date = ""
    if posted_raw:
        try:
            posted_date = parse_date(posted_raw)
        except ValueError:
            posted_date = ""

    description = re.sub(r"\s+", " ", _col(raw, cols.get("description")))
    if not description:
        return None

    # The type column's own words ("Debit", "Deposit") say which way the money
    # went, so a signed amount is read in that light: -20 in a Debit row is
    # still money out. Read before the amount, because it decides how to read it.
    type_direction = (
        direction_from_type(_col(raw, cols.get("direction")))
        if cols.get("direction")
        else ""
    )

    debit_value: float | None = None
    credit_value: float | None = None
    if mapping.amount_mode == "debit_credit":
        debit = parse_money(_col(raw, cols.get("debit")))
        credit = parse_money(_col(raw, cols.get("credit")))
        debit_value, credit_value = debit, credit
        if debit is not None and credit is not None:
            amount = debit - credit
        elif debit is not None:
            amount = debit
        elif credit is not None:
            amount = -credit
        else:
            return None
    else:
        amount = parse_money(_col(raw, cols.get("amount")))
        if amount is None:
            return None

    if mapping.invert_amount:
        amount = -amount

    bank = mapping.account_kind == BANK
    balance = None
    if bank and cols.get("balance"):
        balance = parse_money(_col(raw, cols.get("balance")))

    # Debit and credit columns carry the direction themselves, whatever the sign
    # they were written with. A single amount column gets its direction from the
    # type column when there is one, otherwise from the amount's own sign, which
    # is already card convention: positive is money out.
    direction = ""
    if mapping.amount_mode == "debit_credit" and bank:
        if debit_value is not None and (
            credit_value is None or abs(debit_value) >= abs(credit_value)
        ):
            direction = OUT
        elif credit_value is not None:
            direction = IN
    if not direction:
        direction = type_direction
    if not direction:
        direction = direction_for_amount(amount)

    # One internal sign convention: out positive, in negative. A bank's type
    # column or its debit/credit columns can disagree with the amount's sign, so
    # the direction is what the amount is rebuilt from. A card statement is left
    # exactly as it was parsed, because its own sign is already the convention.
    if bank:
        if direction == OUT:
            amount = abs(amount)
        elif direction == IN:
            amount = -abs(amount)

    return Transaction(
        card=mapping.card.strip() or "Unknown",
        card_last4=mask_account_number(_col(raw, cols.get("card_last4"))),
        transaction_date=transaction_date,
        posted_date=posted_date,
        description=description,
        amount=format_amount(amount),
        category=_col(raw, cols.get("category")),
        source_file=source_file,
        account_kind=BANK if bank else "",
        direction=direction if bank else "",
        balance=format_amount(balance) if balance is not None else "",
    )


def combine_with_mappings(
    statements_dir: Path,
    store: MappingsStore,
    *,
    dedupe: bool = True,
) -> tuple[list[Transaction], dict[str, int], dict[str, int], list[str]]:
    """Combine using named mappings → assigned files."""
    files_by_name = {f.name: f for f in list_statement_files(statements_dir)}
    if not files_by_name:
        raise FileNotFoundError(f"No CSV files found in {statements_dir}")

    all_rows: list[Transaction] = []
    per_file: dict[str, int] = {}
    warnings: list[str] = []
    raw_parsed = 0
    spend_filtered = 0
    seen_files: set[str] = set()

    for mdef in store.mappings.values():
        if not mapping_def_is_complete(mdef):
            if mdef.files:
                warnings.append(f"Mapping {mdef.label!r}: incomplete columns, skipped")
            continue
        for fname in mdef.files:
            if fname in seen_files:
                warnings.append(f"{fname}: listed in multiple mappings, using first")
                continue
            seen_files.add(fname)
            info = files_by_name.get(fname)
            if info is None:
                warnings.append(f"{fname}: file missing in folder, skipped")
                continue
            if info.row_count == 0:
                per_file[fname] = 0
                continue
            fm = file_mapping_from_def(mdef, fname)
            rows, st = parse_file_with_mapping(info.path, fm)
            raw_parsed += st["parsed"]
            spend_filtered += st["spend_filtered"]
            per_file[fname] = len(rows)
            all_rows.extend(rows)

    for name, info in files_by_name.items():
        if name not in seen_files and info.row_count > 0:
            warnings.append(f"{name}: unassigned, skipped")

    before_dedupe = len(all_rows)
    if dedupe:
        all_rows = dedupe_transactions(all_rows)
    stats = {
        "raw_parsed": raw_parsed,
        "spend_filtered": spend_filtered,
        "before_dedupe": before_dedupe,
        "duplicates_removed": before_dedupe - len(all_rows),
        "final": len(all_rows),
    }
    return all_rows, per_file, stats, warnings


def ensure_seed_mappings(
    statements_dir: Path | None = None,
    mappings_path: Path | None = None,
) -> MappingsStore:
    """Load store (migrate if needed). Do not auto-assign new files."""
    mappings_path = mappings_path or DEFAULT_MAPPINGS_PATH
    store = load_mappings(mappings_path)
    # Prune missing files from assignments
    if statements_dir:
        existing = {f.name for f in list_statement_files(statements_dir)}
        for m in store.mappings.values():
            m.files = [f for f in m.files if f in existing]
            m.file_cards = {k: v for k, v in m.file_cards.items() if k in m.files}
        save_mappings(store, mappings_path)
    return store


def create_mapping(
    store: MappingsStore,
    label: str,
    *,
    sample_headers: list[str] | None = None,
    sample_file: str | None = None,
) -> MappingDef:
    mid = unique_mapping_id(store, label)
    if sample_headers:
        mode, cols = suggest_columns(sample_headers)
    else:
        mode, cols = "single", empty_columns()
    mdef = MappingDef(
        id=mid,
        label=label.strip() or mid,
        amount_mode=mode,
        columns=cols,
        spend_only=True,
        default_card=None,
        files=[],
        file_cards={},
        sample_file=sample_file,
    )
    store.mappings[mid] = mdef
    return mdef


def coverage_summary(
    store: MappingsStore,
    files: list[FileInfo],
) -> dict[str, Any]:
    assigned = store.file_to_mapping_id()
    names = [f.name for f in files if f.row_count > 0]
    empty = [f.name for f in files if f.row_count == 0]
    unassigned = [n for n in names if n not in assigned]
    return {
        "total_with_rows": len(names),
        "assigned": len(names) - len(unassigned),
        "unassigned": unassigned,
        "empty": empty,
        "by_mapping": {
            mid: len(m.files) for mid, m in store.mappings.items()
        },
    }
