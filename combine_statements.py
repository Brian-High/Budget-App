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
    value = (value or "").strip()
    if not value:
        return ""
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y"):
        try:
            return datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            continue
    raise ValueError(f"Unrecognized date format: {value!r}")


def parse_money(value: str) -> float | None:
    value = (value or "").strip().replace("$", "").replace(",", "")
    if not value:
        return None
    return float(value)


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

    with path.open(newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        fmt = detect_format(reader.fieldnames)
        return PARSERS[fmt](path, card, reader)


def is_spend(row: Transaction) -> bool:
    """Keep charges only: payments, refunds, and credits are amount <= 0."""
    return float(row.amount) > 0


def combine_statements(
    input_dir: Path,
    *,
    spend_only: bool = True,
) -> tuple[list[Transaction], dict[str, int], dict[str, int]]:
    """Load, optionally filter to spend, and de-dupe.

    Returns (rows, per_file_raw_counts, stats).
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

    # De-dupe while preserving first-seen order (prefer earlier filename sort).
    # If a later export has the same identity but a non-empty category and the
    # kept row is blank, upgrade the category (helps rich Amex replace old Amex).
    seen: dict[tuple[str, ...], int] = {}
    unique: list[Transaction] = []
    for row in all_rows:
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
            "By default only spending (charges) is kept; payments/credits are dropped."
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
    args = parser.parse_args(argv)

    try:
        rows, per_file, stats = combine_statements(
            args.input_dir,
            spend_only=not args.include_credits,
        )
    except (FileNotFoundError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    write_combined(rows, args.output)

    print(f"Read {len(per_file)} file(s), {stats['raw']} raw row(s):")
    for name, count in per_file.items():
        print(f"  {name}: {count}")
    if not args.include_credits:
        print(f"Removed payments/credits: {stats['credits_removed']}")
    print(f"Removed duplicates: {stats['duplicates_removed']}")
    print(f"Final spend transactions: {stats['final']}")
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
