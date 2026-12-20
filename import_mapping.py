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
    detect_format,
    format_amount,
    infer_card_from_filename,
    parse_date,
    parse_money,
    write_combined,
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

    def to_dict(self) -> dict[str, Any]:
        return {
            "card": self.card,
            "amount_mode": self.amount_mode,
            "columns": self.columns,
            "spend_only": self.spend_only,
            "enabled": self.enabled,
            "fingerprint": self.fingerprint,
            "invert_amount": self.invert_amount,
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


def read_statement_dicts(text: str) -> tuple[list[str], list[dict[str, str]]]:
    """Return (headers, data rows) with header keys stripped."""
    reader = dict_reader_from_text(text)
    headers = [
        h.strip()
        for h in (reader.fieldnames or [])
        if h is not None and str(h).strip()
    ]
    rows: list[dict[str, str]] = []
    for raw in reader:
        normalized = {
            (k.strip() if isinstance(k, str) else k): v
            for k, v in raw.items()
            if k is not None
        }
        rows.append(normalized)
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


def suggest_columns(
    headers: list[str],
) -> tuple[str, dict[str, str | None]]:
    """Return (amount_mode, columns) from header heuristics."""
    cols = empty_columns()
    amount_mode = "single"
    lower_map = {h: h.lower().strip() for h in headers}

    def find(*predicates) -> str | None:
        for h, low in lower_map.items():
            if all(p(low, h) for p in predicates):
                return h
        return None

    debit = find(lambda low, _: "debit" in low)
    credit = find(
        lambda low, _: "credit" in low and "credit card" not in low and low != "credits"
    )
    if credit is None:
        credit = find(lambda low, _: low == "credit")

    amount = find(lambda low, _: low == "amount" or low.endswith(" amount"))
    if amount is None:
        amount = find(lambda low, _: "amount" in low and "balance" not in low)

    if debit or credit:
        amount_mode = "debit_credit"
        cols["debit"] = debit
        cols["credit"] = credit
        cols["amount"] = None
    else:
        cols["amount"] = amount
        cols["debit"] = None
        cols["credit"] = None

    trans = find(
        lambda low, _: ("trans" in low and "date" in low)
        or low in ("transaction date", "trans. date", "trans date")
    )
    posted = find(
        lambda low, _: ("post" in low and "date" in low)
        or low in ("posted date", "post date")
    )
    if trans is None:
        trans = find(lambda low, _: low == "date")
    cols["transaction_date"] = trans
    cols["posted_date"] = posted

    cols["description"] = find(
        lambda low, _: any(
            k in low
            for k in (
                "description",
                "merchant",
                "memo",
                "payee",
                "appears on your statement",
            )
        )
    )
    cols["category"] = find(lambda low, _: "categor" in low)
    cols["card_last4"] = find(
        lambda low, _: "card" in low
        and any(k in low for k in ("no", "number", "last", "num"))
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
    return FileMapping(
        card=card,
        amount_mode=amount_mode,
        columns=cols,
        spend_only=True,
        enabled=True,
        fingerprint=fp,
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


# Header fingerprints for the bank exports this app reads with no setup.
# Account labels are filled in later; ``card`` here is only a placeholder.
_BUILTIN_PROFILES: dict[str, tuple[str, FileMapping]] = {
    "capital_one": (
        "Capital One",
        FileMapping(
            card="Capital One",
            amount_mode="debit_credit",
            columns={
                "transaction_date": "Transaction Date",
                "posted_date": "Posted Date",
                "description": "Description",
                "amount": None,
                "debit": "Debit",
                "credit": "Credit",
                "category": "Category",
                "card_last4": "Card No.",
            },
            spend_only=True,
        ),
    ),
    "discover": (
        "Discover",
        FileMapping(
            card="Discover",
            amount_mode="single",
            columns={
                "transaction_date": "Trans. Date",
                "posted_date": "Post Date",
                "description": "Description",
                "amount": "Amount",
                "debit": None,
                "credit": None,
                "category": "Category",
                "card_last4": None,
            },
            spend_only=True,
        ),
    ),
    "amex": (
        "Amex",
        FileMapping(
            card="Amex",
            amount_mode="single",
            columns={
                "transaction_date": "Date",
                "posted_date": None,
                "description": "Description",
                "amount": "Amount",
                "debit": None,
                "credit": None,
                "category": "Category",
                "card_last4": None,
            },
            spend_only=True,
        ),
    ),
}


@dataclass
class FileImportReport:
    name: str
    status: str  # recognized, unrecognized, empty, error
    accounts: list[str]
    rows_kept: int
    headers: list[str]
    message: str = ""
    manual: bool = False


@dataclass
class ImportResult:
    transactions: list[Transaction]
    reports: list[FileImportReport]
    stats: dict[str, int]


def _match_builtin_profile(headers: list[str]) -> tuple[str, FileMapping] | None:
    try:
        fmt = detect_format(headers)
    except ValueError:
        return None
    profile = _BUILTIN_PROFILES.get(fmt)
    if profile is None or not mapping_is_complete(profile[1]):
        return None
    return profile


def _label_rows(
    rows: list[Transaction],
    *,
    filename: str,
    issuer: str,
    last4_names: dict[str, str],
) -> list[Transaction]:
    """Pick an account name.

    A card name in the filename wins. Otherwise reuse that name for any other
    file that carries the same last 4, so an unnamed export of a card you also
    uploaded by name does not show up as a second account. Otherwise fall
    back to the issuer plus last 4, then the issuer alone.
    """
    inferred = infer_card_from_filename(Path(filename))
    labeled: list[Transaction] = []
    for row in rows:
        last4 = (row.card_last4 or "").strip()
        if inferred:
            card = inferred
        elif last4 and last4 in last4_names:
            card = last4_names[last4]
        elif last4:
            card = f"{issuer} · {last4}"
        else:
            card = issuer
        labeled.append(replace(row, card=card))
    return labeled


def import_statement_files(
    files: list[tuple[str, bytes]],
    overrides: dict[str, FileMapping] | None = None,
) -> ImportResult:
    """Parse uploaded statement CSVs. Nothing is written to disk.

    Recognized Capital One, Discover, and Amex exports are parsed immediately.
    ``overrides`` supplies a column mapping for files the built-in profiles miss.
    The personal Venmo payback exclusion is not applied.
    """
    overrides = overrides or {}
    reports: list[FileImportReport] = []
    auto_parsed: list[tuple[str, str, list[Transaction]]] = []
    manual_rows: list[Transaction] = []

    for name, data in files:
        try:
            text = decode_csv_bytes(data)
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
            )
            account = (override.card or "").strip() or "Account"
            parsed = [replace(row, card=account) for row in parsed]
            manual_rows.extend(parsed)
            reports.append(
                FileImportReport(
                    name=name,
                    status="recognized",
                    accounts=[account],
                    rows_kept=len(parsed),
                    headers=headers,
                    manual=True,
                )
            )
            continue

        profile = _match_builtin_profile(headers)
        if profile is None:
            reports.append(
                FileImportReport(
                    name=name,
                    status="unrecognized",
                    accounts=[],
                    rows_kept=0,
                    headers=headers,
                    message="This file is not a Capital One, Discover, or Amex export.",
                )
            )
            continue

        issuer, mapping = profile
        parsed, _stats = parse_dicts_with_mapping(
            nonempty,
            mapping,
            name,
            drop_venmo_paybacks=False,
        )
        auto_parsed.append((name, issuer, parsed))

    last4_names: dict[str, str] = {}
    for filename, _issuer, parsed in auto_parsed:
        inferred = infer_card_from_filename(Path(filename))
        if not inferred:
            continue
        for row in parsed:
            last4 = (row.card_last4 or "").strip()
            if last4 and last4 not in last4_names:
                last4_names[last4] = inferred

    labeled_by_file: dict[str, list[Transaction]] = {}
    for filename, issuer, parsed in auto_parsed:
        labeled = _label_rows(
            parsed,
            filename=filename,
            issuer=issuer,
            last4_names=last4_names,
        )
        labeled_by_file[filename] = labeled
        reports.append(
            FileImportReport(
                name=filename,
                status="recognized",
                accounts=sorted({row.card for row in labeled}) or [issuer],
                rows_kept=len(labeled),
                headers=[],
            )
        )

    # Reports were appended file-by-file for errors, then auto files at the end.
    # Restore upload order.
    order = {name: i for i, (name, _data) in enumerate(files)}
    reports.sort(key=lambda report: order.get(report.name, len(order)))

    all_rows: list[Transaction] = []
    for parsed in labeled_by_file.values():
        all_rows.extend(parsed)
    all_rows.extend(manual_rows)
    before = len(all_rows)
    deduped = dedupe_transactions(all_rows)
    stats = {
        "files": len(files),
        "recognized": sum(1 for report in reports if report.status == "recognized"),
        "unrecognized": sum(1 for report in reports if report.status == "unrecognized"),
        "empty": sum(1 for report in reports if report.status == "empty"),
        "errors": sum(1 for report in reports if report.status == "error"),
        "rows_kept": before,
        "duplicates_removed": before - len(deduped),
        "final": len(deduped),
    }
    return ImportResult(transactions=deduped, reports=reports, stats=stats)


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

    if mapping.amount_mode == "debit_credit":
        debit = parse_money(_col(raw, cols.get("debit")))
        credit = parse_money(_col(raw, cols.get("credit")))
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

    return Transaction(
        card=mapping.card.strip() or "Unknown",
        card_last4=_col(raw, cols.get("card_last4")),
        transaction_date=transaction_date,
        posted_date=posted_date,
        description=description,
        amount=format_amount(amount),
        category=_col(raw, cols.get("category")),
        source_file=source_file,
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
