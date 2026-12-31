#!/usr/bin/env python3
"""Combine credit-card statement CSVs into one normalized file.

Supports Capital One (Journey / Quicksilver), Amex, and Discover exports.
Overlapping exports for the same card are de-duplicated.
"""

from __future__ import annotations

import argparse
import csv
import re
import sys
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

# Input / output defaults relative to this script's directory
DEFAULT_INPUT_DIR = Path(__file__).resolve().parent / "data" / "statements"
DEFAULT_OUTPUT = Path(__file__).resolve().parent / "data" / "combined_transactions.csv"

OUTPUT_FIELDS = [
    "card",
    "card_last4",
    "transaction_date",
    "posted_date",
    "description",
    "amount",
    "category",
    "source_file",
    # Bank rows only; blank on a card row.
    "account_kind",
    "direction",
    "balance",
]


@dataclass(frozen=True)
class Transaction:
    card: str
    card_last4: str
    transaction_date: str  # YYYY-MM-DD
    posted_date: str  # YYYY-MM-DD or ""
    description: str
    amount: str  # signed decimal string; +spend, -payment/credit
    category: str
    source_file: str
    # Bank statements only. Empty on a card row, so nothing that reads a card
    # export has to know about them.
    account_kind: str = ""  # "bank" on a checking/savings row
    direction: str = ""  # "out" (money leaving) or "in" (money arriving)
    balance: str = ""  # the running balance after the row, signed decimal

    def dedupe_key(self) -> tuple[str, ...]:
        """Identity for cross-file de-duplication within a card."""
        return (
            self.card,
            self.card_last4,
            self.transaction_date,
            self.posted_date,
            self.description.strip().lower(),
            self.amount,
        )


def parse_date(value: str) -> str:
    """Normalize many bank date formats to YYYY-MM-DD.

    Supports ISO datetimes (Venmo: 2024-04-01T14:39:46), US slashes, etc.
    """
    value = (value or "").strip()
    if not value:
        return ""
    # ISO date or datetime (with optional timezone Z / offset)
    try:
        iso = value.replace("Z", "+00:00")
        if "T" in iso or (len(iso) >= 10 and iso[4] == "-" and iso[7] == "-"):
            return datetime.fromisoformat(iso[:19] if "T" in iso else iso[:10]).date().isoformat()
    except ValueError:
        pass
    for fmt in (
        "%Y-%m-%d",
        "%Y-%m-%d %H:%M:%S",
        "%m/%d/%Y",
        "%m/%d/%y",
        "%m-%d-%Y",
        "%d/%m/%Y",
    ):
        try:
            return datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            continue
    # Last resort: date part before space / T
    for sep in ("T", " "):
        if sep in value:
            try:
                return parse_date(value.split(sep, 1)[0])
            except ValueError:
                break
    raise ValueError(f"Unrecognized date format: {value!r}")


def parse_money(value: str) -> float | None:
    """Parse currency strings from banks / Venmo.

    Handles: 12.34, $12.34, - $520.00, + $50.00, (12.34), 1,234.56
    """
    value = (value or "").strip()
    if not value:
        return None
    # Unicode minus / en-dash
    value = value.replace("\u2212", "-").replace("\u2013", "-")
    neg = False
    if value.startswith("(") and value.endswith(")"):
        neg = True
        value = value[1:-1].strip()
    value = value.replace("$", "").replace(",", "")
    value = re.sub(r"\s+", "", value)
    if value.startswith("+"):
        value = value[1:]
    if value.startswith("-"):
        neg = True
        value = value[1:]
    if not value:
        return None
    try:
        amount = float(value)
    except ValueError:
        return None
    return -amount if neg else amount


def format_amount(value: float) -> str:
    # Keep two decimal places; avoid -0.00
    if abs(value) < 0.000_000_1:
        value = 0.0
    return f"{value:.2f}"


def infer_card_from_filename(path: Path) -> str | None:
    name = path.stem.lower()
    # Longer / more specific names first
    mapping = (
        ("quicksilver", "Quicksilver"),
        ("journey", "Journey"),
        ("discover", "Discover"),
        ("amex", "Amex"),
        ("american express", "Amex"),
    )
    for needle, label in mapping:
        if needle in name:
            return label
    return None


def detect_format(fieldnames: list[str] | None) -> str:
    fields = {f.strip() for f in (fieldnames or [])}
    if {"Transaction Date", "Posted Date", "Debit", "Credit"} <= fields:
        return "capital_one"
    if {"Trans. Date", "Post Date", "Amount"} <= fields:
        return "discover"
    if {"Date", "Description", "Amount"} <= fields:
        return "amex"
    raise ValueError(f"Unknown CSV schema with columns: {sorted(fields)}")


def parse_capital_one(path: Path, card: str, reader: csv.DictReader) -> list[Transaction]:
    rows: list[Transaction] = []
    for raw in reader:
        debit = parse_money(raw.get("Debit", ""))
        credit = parse_money(raw.get("Credit", ""))
        if debit is not None and credit is not None:
            amount = debit - credit
        elif debit is not None:
            amount = debit
        elif credit is not None:
            amount = -credit
        else:
            continue  # empty row

        last4 = (raw.get("Card No.") or "").strip()
        rows.append(
            Transaction(
                card=card,
                card_last4=last4,
                transaction_date=parse_date(raw.get("Transaction Date", "")),
                posted_date=parse_date(raw.get("Posted Date", "")),
                description=(raw.get("Description") or "").strip(),
                amount=format_amount(amount),
                category=(raw.get("Category") or "").strip(),
                source_file=path.name,
            )
        )
    return rows


def parse_amex(path: Path, card: str, reader: csv.DictReader) -> list[Transaction]:
    """Parse simple or rich Amex exports (rich includes Category)."""
    rows: list[Transaction] = []
    for raw in reader:
        amount = parse_money(raw.get("Amount", ""))
        if amount is None:
            continue
        rows.append(
            Transaction(
                card=card,
                card_last4="",
                transaction_date=parse_date(raw.get("Date", "")),
                posted_date="",
                description=re.sub(r"\s+", " ", (raw.get("Description") or "").strip()),
                amount=format_amount(amount),
                category=(raw.get("Category") or "").strip(),
                source_file=path.name,
            )
        )
    return rows


def parse_discover(path: Path, card: str, reader: csv.DictReader) -> list[Transaction]:
    rows: list[Transaction] = []
    for raw in reader:
        amount = parse_money(raw.get("Amount", ""))
        if amount is None:
            continue
        rows.append(
            Transaction(
                card=card,
                card_last4="",
                transaction_date=parse_date(raw.get("Trans. Date", "")),
                posted_date=parse_date(raw.get("Post Date", "")),
                description=(raw.get("Description") or "").strip(),
                amount=format_amount(amount),
                category=(raw.get("Category") or "").strip(),
                source_file=path.name,
            )
        )
    return rows


PARSERS = {
    "capital_one": parse_capital_one,
    "amex": parse_amex,
    "discover": parse_discover,
}


def load_statement(path: Path) -> list[Transaction]:
    card = infer_card_from_filename(path)
    if not card:
        raise ValueError(
            f"Cannot infer card from filename {path.name!r}. "
            "Expected Journey, Quicksilver, Amex, or Discover in the name."
        )

    # Skip leading blank lines (same as import_mapping.open_statement_csv)
    from import_mapping import open_statement_csv

    reader = open_statement_csv(path)
    fieldnames = [
        h.strip() if isinstance(h, str) else h for h in (reader.fieldnames or [])
    ]
    # Re-bind reader rows with stripped keys via a thin wrapper is hard;
    # detect_format only needs names.
    fmt = detect_format(fieldnames)
    return PARSERS[fmt](path, card, reader)


def is_spend(row: Transaction) -> bool:
    """Keep charges only: payments, refunds, and credits are amount <= 0."""
    return float(row.amount) > 0


def dedupe_transactions(rows: list[Transaction]) -> list[Transaction]:
    """De-dupe; prefer non-empty category when merging duplicates."""
    seen: dict[tuple[str, ...], int] = {}
    unique: list[Transaction] = []
    for row in rows:
        key = row.dedupe_key()
        if key in seen:
            idx = seen[key]
            kept = unique[idx]
            if not kept.category and row.category:
                unique[idx] = Transaction(
                    card=kept.card,
                    card_last4=kept.card_last4,
                    transaction_date=kept.transaction_date,
                    posted_date=kept.posted_date,
                    description=kept.description,
                    amount=kept.amount,
                    category=row.category,
                    source_file=kept.source_file,
                )
            continue
        seen[key] = len(unique)
        unique.append(row)
    unique.sort(key=lambda t: (t.transaction_date, t.card, t.description, t.amount))
    return unique


def combine_statements(
    input_dir: Path,
    *,
    spend_only: bool = True,
) -> tuple[list[Transaction], dict[str, int], dict[str, int]]:
    """Load via legacy format sniffers, optionally filter to spend, and de-dupe.

    Returns (rows, per_file_raw_counts, stats).
    Prefer ``import_mapping.combine_with_mappings`` when column maps exist.
    """
    files = sorted(p for p in input_dir.glob("*.csv") if p.is_file())
    if not files:
        raise FileNotFoundError(f"No CSV files found in {input_dir}")

    all_rows: list[Transaction] = []
    per_file: dict[str, int] = {}
    for path in files:
        rows = load_statement(path)
        per_file[path.name] = len(rows)
        all_rows.extend(rows)

    raw_count = len(all_rows)
    if spend_only:
        all_rows = [row for row in all_rows if is_spend(row)]
    spend_filtered = raw_count - len(all_rows)

    unique = dedupe_transactions(all_rows)
    stats = {
        "raw": raw_count,
        "credits_removed": spend_filtered,
        "after_spend_filter": raw_count - spend_filtered,
        "duplicates_removed": (raw_count - spend_filtered) - len(unique),
        "final": len(unique),
    }
    return unique, per_file, stats


def write_combined(rows: list[Transaction], output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=OUTPUT_FIELDS)
        writer.writeheader()
        for row in rows:
            writer.writerow(asdict(row))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Combine credit-card statement CSVs into one normalized CSV. "
            "Uses data/import_mappings.json when present; otherwise legacy sniffers. "
            "By default only spending (charges) is kept."
        )
    )
    parser.add_argument(
        "-i",
        "--input-dir",
        type=Path,
        default=DEFAULT_INPUT_DIR,
        help=f"Folder of statement CSVs (default: {DEFAULT_INPUT_DIR})",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help=f"Output CSV path (default: {DEFAULT_OUTPUT})",
    )
    parser.add_argument(
        "--include-credits",
        action="store_true",
        help="Keep payments/credits/refunds (amount <= 0) as well as spend.",
    )
    parser.add_argument(
        "--legacy",
        action="store_true",
        help="Force legacy format sniffers (ignore import_mappings.json).",
    )
    parser.add_argument(
        "--mappings",
        type=Path,
        default=None,
        help="Path to import_mappings.json (default: data/import_mappings.json)",
    )
    args = parser.parse_args(argv)

    try:
        if not args.legacy:
            from import_mapping import (
                combine_with_mappings,
                ensure_seed_mappings,
                load_mappings,
            )

            mappings_path = args.mappings
            store = ensure_seed_mappings(args.input_dir, mappings_path)
            if args.include_credits:
                for m in store.mappings.values():
                    m.spend_only = False
            rows, per_file, stats, warnings = combine_with_mappings(
                args.input_dir, store, dedupe=True
            )
            for w in warnings:
                print(f"warning: {w}", file=sys.stderr)
            write_combined(rows, args.output)
            print(f"Mode: named mappings ({len(store.mappings)} mapping(s))")
            print(f"Read {len(per_file)} file(s), {stats['raw_parsed']} parsed row(s):")
            for name, count in per_file.items():
                print(f"  {name}: {count} kept")
            print(f"Removed payments/credits: {stats['spend_filtered']}")
            print(f"Removed duplicates: {stats['duplicates_removed']}")
            print(f"Final spend transactions: {stats['final']}")
        else:
            rows, per_file, stats = combine_statements(
                args.input_dir,
                spend_only=not args.include_credits,
            )
            write_combined(rows, args.output)
            print("Mode: legacy format sniffers")
            print(f"Read {len(per_file)} file(s), {stats['raw']} raw row(s):")
            for name, count in per_file.items():
                print(f"  {name}: {count}")
            if not args.include_credits:
                print(f"Removed payments/credits: {stats['credits_removed']}")
            print(f"Removed duplicates: {stats['duplicates_removed']}")
            print(f"Final spend transactions: {stats['final']}")
    except (FileNotFoundError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    print(f"Wrote {args.output}")

    by_card: dict[str, int] = {}
    for row in rows:
        by_card[row.card] = by_card.get(row.card, 0) + 1
    print("By card:")
    for card, count in sorted(by_card.items()):
        print(f"  {card}: {count}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
