"""Write synthetic statement CSVs for the static UI and tests."""

from __future__ import annotations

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


def journey_rows() -> str:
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
        # payment / credit
        lines.append(f"2026-{month:02d}-25,2026-{month:02d}-25,4412,AUTOPAY PAYMENT,Payments and Credits,,420.00")
    # overlapping duplicate of the first January row
    lines.append("2026-01-01,2026-01-02,4412,SHELL OIL 12991,Gas/Automotive,42.33,")
    return "\n".join(lines)


def discover_rows() -> str:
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
        lines.append(f"{month:02d}/26/2026,{month:02d}/26/2026,INTERNET PAYMENT,-310.00,Payments and Credits")
    return "\n".join(lines)


def amex_rows() -> str:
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
        lines.append(f"{month:02d}/27/2026,PAYMENT RECEIVED,-500.00,Payments")
    return "\n".join(lines)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "2026 Journey.csv").write_text(JOURNEY.format(rows=journey_rows()), encoding="utf-8")
    (OUT / "2026 Discover.csv").write_text(DISCOVER.format(rows=discover_rows()), encoding="utf-8")
    (OUT / "2026 Amex.csv").write_text(AMEX.format(rows=amex_rows()), encoding="utf-8")
    (OUT / "2026 Checking.csv").write_text(bank_rows(), encoding="utf-8")
    print(OUT)


# A checking account in the owner's export format, comma-separated. The real
# export is tab-separated with a padded Account Number column; the reader treats
# both the same, and one sample keeps the file readable in a diff.
BANK = """Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance
{rows}
"""

ACCOUNT = "62913756"
OPENING_BALANCE = 3412.55


def bank_rows() -> str:
    """A year of checking activity, with a running balance after every row.

    Deliberately the shapes the later steps have to handle: card payments to
    three issuers, payroll deposits, rent, a Venmo send, a transfer to savings,
    and a monthly contribution to a brokerage. Amounts are positive with a
    Debit/Credit type, the way the owner's export writes them, and the balance
    is the account's balance after the row once the rows are in date order —
    which is how a bank writes it.

    Rent is paid through Cash App, which is the owner's own habit, and a roommate
    pays half of it back through Venmo a day or two later. Three Venmo payments
    also leave every month — a utilities split on the 15th, a send to a friend on
    the 27th — and only the first two come back at the same amount on the same
    day. "Every charge from Venmo" would file all three together; the series
    list offers them one at a time.

    The repayment is the case this sample exists for: the rent leaves at its full
    amount, and the Venmo that comes back is money in that is not income. Filed
    as a repayment for Rent, it takes Rent down to the half that was really the
    visitor's, and it comes off the cash flow's out side rather than inflating
    both sides of it.
    """
    entries: list[tuple[str, str, str, float]] = []

    def add(day: str, description: str, kind: str, amount: float) -> None:
        entries.append((day, description, kind, amount))

    for month in range(1, 13):
        mm = f"{month:02d}"
        # Payroll on the 1st and the 15th.
        add(f"2026-{mm}-01", "ACME CORP DIRECT DEP", "Credit", 2875.44)
        add(f"2026-{mm}-15", "ACME CORP DIRECT DEP", "Credit", 2875.44)
        # Rent on the 2nd, sent to the landlord through Cash App: the same
        # amount on the same day every month, which is what makes it a series.
        add(f"2026-{mm}-02", "CASH APP*PARK AVENUE APTS RENT", "Debit", 1850.00)
        # A roommate's half back through Venmo, a day later. Money in, and the
        # series the repayment rule is for.
        add(f"2026-{mm}-03", "VENMO PAYMENT FROM J KIM", "Credit", 925.00)
        # A utilities split, also through Venmo, on the 15th. A different
        # amount on a different day, so it is a second series rather than part
        # of the rent.
        add(f"2026-{mm}-15", "VENMO PAYMENT TO S PATEL", "Debit", 45.00)
        # Card payments. These pay the exact credits the three card samples
        # show, a day or two before the card side posts them, so each payment
        # matches the statement it belongs to. The card samples are left alone;
        # the account is what bends to them.
        add(f"2026-{mm}-25", "CAPITAL ONE CARD PAYMENT", "Debit", 420.00)
        add(f"2026-{mm}-26", "DISCOVER PAYMENT", "Debit", 310.00)
        add(f"2026-{mm}-27", "AMEX EPAYMENT", "Debit", 500.00)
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
        # Money moved into a brokerage. Two shapes on purpose: an automatic
        # contribution the broker's name alone identifies, and one the bank
        # words as a retirement contribution with no firm named at all.
        add(f"2026-{mm}-03", "ROBINHOOD SECURITIES", "Debit", 250.00)
        add(f"2026-{mm}-14", "FIDELITY INVESTMENTS", "Debit", 300.00)
        add(f"2026-{mm}-20", "ROTH IRA CONTRIBUTION", "Debit", 150.00)

    entries.sort(key=lambda entry: (entry[0], entry[1]))
    lines: list[str] = []
    balance = OPENING_BALANCE
    for day, description, kind, amount in entries:
        balance += -amount if kind == "Debit" else amount
        lines.append(f"{ACCOUNT},{description},{day},{kind},{amount:.2f},{balance:.2f}")
    return BANK.format(rows="\n".join(lines))


if __name__ == "__main__":
    main()
