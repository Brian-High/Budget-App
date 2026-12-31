"""Write synthetic statement CSVs for the static UI and tests."""

from __future__ import annotations

import calendar
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "web" / "sample"

JOURNEY = """Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit
{rows}
"""

DISCOVER = """Trans. Date,Post Date,Description,Amount,Category
{rows}
"""

AMEX = """Date,Description,Amount,Category
{rows}
"""


def journey_rows(payments) -> str:
    lines = []
    merchants = [
        ("COSTCO WHSE #441", "Merchandise", 86.42),
        ("SHELL OIL 12991", "Gas/Automotive", 41.18),
        ("CHIPOTLE 2210", "Dining", 14.75),
        ("HOME DEPOT #1022", "Merchandise", 63.09),
        ("NETFLIX.COM", "Other Services", 15.49),
        ("TRADER JOE'S #512", "Merchandise", 52.30),
        ("AMAZON MARKETPLACE", "Merchandise", 27.64),
        ("STARBUCKS 8821", "Dining", 6.45),
    ]
    for month in range(1, 13):
        for day in range(1, 23):
            desc, cat, base = merchants[(month + day) % len(merchants)]
            amount = round(base + (day % 5) * 1.15, 2)
            lines.append(
                f"2026-{month:02d}-{day:02d},2026-{month:02d}-{min(day + 1, 28):02d},4412,{desc},{cat},{amount:.2f},"
            )
        # The payment this card received, the same amount the checking account
        # sent a day earlier.
        pay_day, pay_amount = payments["journey"][month - 1]
        lines.append(
            f"{pay_day},{pay_day},4412,AUTOPAY PAYMENT,Payments and Credits,,{pay_amount:.2f}"
        )
    # overlapping duplicate of the first January row
    lines.append("2026-01-01,2026-01-02,4412,SHELL OIL 12991,Gas/Automotive,42.33,")
    return "\n".join(lines)


def discover_rows(payments) -> str:
    lines = []
    merchants = [
        ("KROGER #118", "Supermarkets", 73.20),
        ("CHEVRON 00921", "Gasoline", 38.55),
        ("TACO BELL 441", "Restaurants", 11.80),
        ("CINEMARK 22", "Travel/ Entertainment", 18.00),
        ("SPOTIFY USA", "Services", 10.99),
    ]
    for month in range(1, 13):
        for day in range(2, 24):
            desc, cat, base = merchants[(month + day) % len(merchants)]
            amount = round(base + (day % 4) * 0.85, 2)
            lines.append(f"{month:02d}/{day:02d}/2026,{month:02d}/{min(day + 1, 28):02d}/2026,{desc},{amount:.2f},{cat}")
        pay_day, pay_amount = payments["discover"][month - 1]
        day = int(pay_day[-2:])
        lines.append(
            f"{month:02d}/{day:02d}/2026,{month:02d}/{day:02d}/2026,INTERNET PAYMENT,-{pay_amount:.2f},Payments and Credits"
        )
    return "\n".join(lines)


def amex_rows(payments) -> str:
    lines = []
    merchants = [
        ("WHOLEFDS MKT 102", "Merchandise-Groceries", 64.10),
        ("DELTA AIR LINES", "Travel-Airline", 248.40),
        ("OPENAI *CHATGPT", "Business Services", 20.00),
        ("REI #88", "Merchandise-Sporting Goods", 79.95),
        ("TST* TWO FOOLS", "Restaurant-Bar & Café", 46.20),
    ]
    for month in range(1, 13):
        for day in range(3, 25):
            desc, cat, base = merchants[(month + day) % len(merchants)]
            amount = round(base + (day % 3) * 1.05, 2)
            # keep airfare from dominating every few days
            if "DELTA" in desc and day % 7:
                desc, cat, amount = "WHOLEFDS MKT 102", "Merchandise-Groceries", 58.40
            lines.append(f"{month:02d}/{day:02d}/2026,{desc},{amount:.2f},{cat}")
        pay_day, pay_amount = payments["amex"][month - 1]
        day = int(pay_day[-2:])
        lines.append(f"{month:02d}/{day:02d}/2026,PAYMENT RECEIVED,-{pay_amount:.2f},Payments")
    return "\n".join(lines)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    # The card payments and the checking account's payments to those cards are
    # one list, so the two sides of each payment carry the same amount and land
    # within a day of each other — which is what makes them match.
    payments = card_payments()
    (OUT / "2026 Journey.csv").write_text(JOURNEY.format(rows=journey_rows(payments)), encoding="utf-8")
    (OUT / "2026 Discover.csv").write_text(DISCOVER.format(rows=discover_rows(payments)), encoding="utf-8")
    (OUT / "2026 Amex.csv").write_text(AMEX.format(rows=amex_rows(payments)), encoding="utf-8")
    (OUT / "2026 Checking.csv").write_text(bank_rows(payments), encoding="utf-8")
    print(OUT)


# One card payment per card per month, as the card statement's credit and the
# checking account's debit. The card side posts a day after the bank side, which
# is how a payment actually lands.
PAYMENT_DAY = 25


def _day_in(month: int, day: int) -> str:
    """A real day in 2026, clamped so a February payment is never the 29th."""
    last = calendar.monthrange(2026, month)[1]
    return f"2026-{month:02d}-{min(day, last):02d}"


def card_payments() -> dict[str, list[tuple[str, float]]]:
    """The month-by-month payments to each card, shared by both sides.

    Amounts drift a little each month, the way a real balance does, and are the
    same on both sides so a match is a real match rather than a coincidence.
    The card side posts a few days after the account side, which is how a
    payment actually lands.
    """
    out: dict[str, list[tuple[str, float]]] = {}
    for card in ("journey", "discover", "amex"):
        out[card] = []
    for month in range(1, 13):
        out["journey"].append((_day_in(month, PAYMENT_DAY), round(420.00 + month * 3.10, 2)))
        out["discover"].append((_day_in(month, PAYMENT_DAY + 2), round(310.00 + month * 2.45, 2)))
        out["amex"].append((_day_in(month, PAYMENT_DAY + 4), round(730.00 + month * 4.80, 2)))
    return out


# A checking account in the owner's export format, comma-separated. The real
# export is tab-separated with a padded Account Number column; the reader treats
# both the same, and one sample keeps the file readable in a diff.
BANK = """Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance
{rows}
"""

ACCOUNT = "62913756"
OPENING_BALANCE = 3412.55


def bank_rows(payments) -> str:
    """A year of checking activity, with a running balance after every row.

    Deliberately the shapes the later steps have to handle: card payments to
    three issuers, payroll deposits, rent, a Venmo send, and a transfer to
    savings. Amounts are positive with a Debit/Credit type, the way the owner's
    export writes them, and the balance is the account's balance after the row
    once the rows are in date order — which is how a bank writes it.
    """
    entries: list[tuple[str, str, str, float]] = []

    def add(day: str, description: str, kind: str, amount: float) -> None:
        entries.append((day, description, kind, amount))

    for month in range(1, 13):
        mm = f"{month:02d}"
        # Payroll on the 1st and the 15th.
        add(f"2026-{mm}-01", "ACME CORP DIRECT DEP", "Credit", 2875.44)
        add(f"2026-{mm}-15", "ACME CORP DIRECT DEP", "Credit", 2875.44)
        # Rent on the 2nd.
        add(f"2026-{mm}-02", "RENT PAYMENT PARK AVENUE APTS", "Debit", 1850.00)
        # Card payments. Each one leaves a day before the card statement shows
        # it arriving, and for the same amount, so the two sides match.
        for card, description in (
            ("journey", "CAPITAL ONE CARD PAYMENT"),
            ("discover", "DISCOVER PAYMENT"),
            ("amex", "AMEX EPAYMENT"),
        ):
            day, amount = payments[card][month - 1]
            add(day, description, "Debit", amount)
        # Everyday spending from the account.
        add(f"2026-{mm}-05", "KROGER #118", "Debit", 84.30 + (month % 4) * 6.15)
        add(f"2026-{mm}-09", "CITY WATER UTILITY", "Debit", 46.80 + (month % 3) * 2.40)
        add(f"2026-{mm}-11", "VERIZON WIRELESS", "Debit", 95.00)
        add(f"2026-{mm}-16", "SHELL OIL 57443", "Debit", 52.10 + (month % 5) * 3.30)
        add(f"2026-{mm}-22", "CHIPOTLE 2210", "Debit", 16.85 + (month % 3) * 1.45)
        # Money moved to savings, and a Venmo send that is not spending here.
        add(f"2026-{mm}-25", "TRANSFER TO SAVINGS", "Debit", 400.00)
        add(f"2026-{mm}-27", "VENMO PAYMENT TO MARCUS L", "Debit", 65.00 + (month % 4) * 5.00)
        # Interest lands at month end.
        add(f"2026-{mm}-28", "INTEREST PAYMENT", "Credit", 1.85)

    entries.sort(key=lambda entry: (entry[0], entry[1]))
    lines: list[str] = []
    balance = OPENING_BALANCE
    for day, description, kind, amount in entries:
        balance += -amount if kind == "Debit" else amount
        lines.append(f"{ACCOUNT},{description},{day},{kind},{amount:.2f},{balance:.2f}")
    return BANK.format(rows="\n".join(lines))


if __name__ == "__main__":
    main()
