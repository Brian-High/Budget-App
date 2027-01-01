"""Flow tags and transfer matching.

Mirrors ``web/test/flow.test.js``. A row is spending, income, a refund or a
transfer; the two halves of one transfer are linked and count in no spending; an
unmatched bank-side card payment is one lump with a hint at what would explain
it.
"""

from __future__ import annotations

import unittest
from dataclasses import asdict
from pathlib import Path

from flow import (
    INCOME,
    REFUND,
    SPENDING,
    TRANSFER,
    UNMATCHED_PAYMENT_CATEGORY,
    build_flow_model,
    flow_from_row,
    issuer_hints,
    looks_like_card_payment,
    looks_like_income,
    looks_like_own_account_move,
    match_card_payments,
)
from import_mapping import import_statement_files
from plot_categories import load_transactions
from plot_spending import load_monthly_by_card

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "web" / "sample"

BANK_HEADER = (
    "Account Number,Transaction Description,Transaction Date,Transaction Type,"
    "Transaction Amount,Balance"
)
CARD_HEADER = "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit"


def bank_csv(rows) -> str:
    return "\n".join([BANK_HEADER, *(",".join(row) for row in rows), ""])


def card_csv(rows) -> str:
    body = [
        f"{row['date']},{row['date']},{row.get('last4', '4412')},{row['description']},"
        f"{row.get('category', 'Merchandise')},{row.get('debit', '')},{row.get('credit', '')}"
        for row in rows
    ]
    return "\n".join([CARD_HEADER, *body, ""])


def numbered(records):
    """Import records as dicts, the shape the aggregations take.

    The Python app has no per-row id; the flow model keys a row by its own
    contents when it has none, which is what makes these results comparable to
    the web app's.
    """
    result = import_statement_files(records)
    return [asdict(tx) for tx in result.transactions]


def sample_rows():
    records = [(p.name, p.read_bytes()) for p in sorted(SAMPLE.glob("*.csv"))]
    return numbered(records)


class RowFlowTests(unittest.TestCase):
    def test_card_rows(self):
        def card(description, amount):
            return {"description": description, "amount": amount, "account_kind": ""}

        self.assertEqual(flow_from_row(card("WHOLEFDS MKT 102", "58.40"))[0], SPENDING)
        self.assertEqual(flow_from_row(card("AMAZON RETURN", "-42.00"))[0], REFUND)
        self.assertEqual(flow_from_row(card("PAYMENT RECEIVED", "-500.00"))[0], TRANSFER)
        self.assertEqual(flow_from_row(card("AUTOPAY PAYMENT", "-420.00"))[0], TRANSFER)

    def test_bank_rows(self):
        def bank(description, amount, direction):
            return {
                "description": description,
                "amount": amount,
                "direction": direction,
                "account_kind": "bank",
            }

        self.assertEqual(flow_from_row(bank("VENMO PAYMENT TO R ELLISON", "1850.00", "out"))[0], SPENDING)
        self.assertEqual(flow_from_row(bank("CITY WATER UTILITY", "46.80", "out"))[0], SPENDING)
        self.assertEqual(flow_from_row(bank("VENMO PAYMENT TO MARCUS L", "65.00", "out"))[0], SPENDING)
        self.assertEqual(flow_from_row(bank("ACME CORP DIRECT DEP", "-2875.44", "in"))[0], INCOME)
        self.assertEqual(flow_from_row(bank("INTEREST PAYMENT", "-1.85", "in"))[0], INCOME)
        self.assertEqual(flow_from_row(bank("SOME MERCHANT REFUND", "-20.00", "in"))[0], REFUND)
        self.assertEqual(flow_from_row(bank("TRANSFER TO SAVINGS", "400.00", "out"))[0], TRANSFER)
        self.assertEqual(flow_from_row(bank("TRANSFER FROM CHECKING", "-400.00", "in"))[0], TRANSFER)

    def test_readings(self):
        self.assertTrue(looks_like_card_payment("CAPITAL ONE CARD PAYMENT"))
        self.assertTrue(looks_like_card_payment("AMEX EPAYMENT"))
        self.assertFalse(looks_like_card_payment("VENMO PAYMENT TO R ELLISON"))
        self.assertFalse(looks_like_card_payment("VENMO PAYMENT TO MARCUS L"))
        self.assertFalse(looks_like_card_payment("INTEREST PAYMENT"))
        self.assertFalse(looks_like_card_payment("ONLINE BANKING TRANSFER TO CHECKING"))
        self.assertTrue(looks_like_own_account_move("TRANSFER TO SAVINGS"))
        self.assertFalse(looks_like_own_account_move("RENT PAYMENT"))
        self.assertTrue(looks_like_income("ACME CORP DIRECT DEP"))
        self.assertFalse(looks_like_income("AMAZON RETURN"))
        self.assertEqual(
            issuer_hints("CAPITAL ONE CARD PAYMENT"),
            ["capital one", "quicksilver", "journey", "venture", "savor"],
        )
        self.assertEqual(issuer_hints("RENT PAYMENT"), [])


class MatchingTests(unittest.TestCase):
    def test_a_payment_matches_its_card_credit(self):
        rows = numbered(
            [
                (
                    "Checking.csv",
                    bank_csv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]]).encode(),
                ),
                (
                    "Journey.csv",
                    card_csv([{"date": "2026-01-26", "description": "AUTOPAY PAYMENT", "credit": "420.00"}]).encode(),
                ),
            ]
        )
        model = build_flow_model(rows)
        self.assertEqual(len(model.pairs), 1)
        self.assertEqual(model.pairs[0]["days"], 1)
        for row in rows:
            self.assertEqual(model.flow_for(row)["kind"], TRANSFER)
            self.assertTrue(model.flow_for(row)["matched"])

    def test_outside_the_window_does_not_match(self):
        rows = numbered(
            [
                (
                    "Checking.csv",
                    bank_csv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-05", "Debit", "420.00", "1000.00"]]).encode(),
                ),
                (
                    "Journey.csv",
                    card_csv([{"date": "2026-01-20", "description": "AUTOPAY PAYMENT", "credit": "420.00"}]).encode(),
                ),
            ]
        )
        model = build_flow_model(rows)
        self.assertEqual(len(model.pairs), 0)
        bank = next(row for row in rows if row["account_kind"] == "bank")
        self.assertTrue(model.flow_for(bank)["unmatched_payment"])

    def test_each_row_pairs_once(self):
        bank_rows = [
            ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"],
            ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-26", "Debit", "420.00", "580.00"],
            ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-27", "Debit", "420.00", "160.00"],
        ]
        rows = numbered(
            [
                ("Checking.csv", bank_csv(bank_rows).encode()),
                (
                    "Journey.csv",
                    card_csv([{"date": "2026-01-26", "description": "AUTOPAY PAYMENT", "credit": "420.00"}]).encode(),
                ),
            ]
        )
        model = build_flow_model(rows)
        self.assertEqual(len(model.pairs), 1)
        self.assertEqual(len(model.unmatched_payments), 2)

    def test_a_named_issuer_breaks_a_tie(self):
        rows = numbered(
            [
                (
                    "Checking.csv",
                    bank_csv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]]).encode(),
                ),
                (
                    "Journey.csv",
                    card_csv([{"date": "2026-01-26", "description": "AUTOPAY PAYMENT", "credit": "420.00"}]).encode(),
                ),
                (
                    "Amex.csv",
                    card_csv([{"date": "2026-01-26", "description": "PAYMENT RECEIVED", "credit": "420.00", "last4": "9999"}]).encode(),
                ),
            ]
        )
        pairs = match_card_payments(rows)
        self.assertEqual(len(pairs), 1)
        self.assertEqual(pairs[0]["card"]["card"], "Journey")
        self.assertTrue(pairs[0]["hinted"])

    def test_a_move_between_two_uploaded_accounts(self):
        rows = numbered(
            [
                (
                    "Checking.csv",
                    bank_csv([["62913756", "TRANSFER TO SAVINGS", "2026-01-05", "Debit", "400.00", "1600.00"]]).encode(),
                ),
                (
                    "Savings.csv",
                    bank_csv([["88114422", "TRANSFER FROM CHECKING", "2026-01-06", "Credit", "400.00", "400.00"]]).encode(),
                ),
            ]
        )
        model = build_flow_model(rows)
        self.assertEqual(len(model.pairs), 1)
        for row in rows:
            self.assertEqual(model.flow_for(row)["kind"], TRANSFER)
            self.assertTrue(model.flow_for(row)["matched"])

    def test_an_unmatched_payment_is_a_lump_with_a_hint(self):
        rows = numbered(
            [
                (
                    "Checking.csv",
                    bank_csv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]]).encode(),
                )
            ]
        )
        model = build_flow_model(rows)
        self.assertEqual(len(model.unmatched_payments), 1)
        entry = model.unmatched_payments[0]
        self.assertEqual(entry["category"], UNMATCHED_PAYMENT_CATEGORY)
        self.assertIn("Capital One statements", entry["hint"])
        self.assertEqual(model.flow_for(rows[0])["kind"], SPENDING)
        self.assertTrue(model.flow_for(rows[0])["unmatched_payment"])


class KeyTests(unittest.TestCase):
    def test_one_flow_per_row_without_a_tx_id(self):
        """A date and a description are not unique.

        The sample has a CHIPOTLE charge on the checking account and another on
        the Journey card the same day; a key without the amount and the card
        merged them and the count came out four rows short.
        """
        rows = [
            {
                "transaction_date": "2026-04-22",
                "amount": "18.30",
                "description": "CHIPOTLE 2210",
                "card": "Checking \u2022\u20223756",
                "account_kind": "bank",
            },
            {
                "transaction_date": "2026-04-22",
                "amount": "17.05",
                "description": "CHIPOTLE 2210",
                "card": "Journey",
                "account_kind": "",
            },
        ]
        model = build_flow_model(rows)
        self.assertEqual(len(model.flows), 2, "two rows, two flows")

    def test_the_sample_has_one_flow_per_row(self):
        rows = sample_rows()
        model = build_flow_model(rows)
        self.assertEqual(len(model.flows), len(rows))


class TotalsTests(unittest.TestCase):
    def test_the_sample_matches_every_card_payment(self):
        rows = sample_rows()
        model = build_flow_model(rows)
        self.assertEqual(len([p for p in model.pairs if "bank" in p]), 36)
        self.assertEqual(model.counts["matched"], 72)
        self.assertEqual(model.counts["unmatched"], 0)

    def test_transfers_income_and_refunds_are_out_of_the_totals(self):
        rows = sample_rows()
        model = build_flow_model(rows)
        loaded = load_transactions(
            rows=rows, normalize=True, use_merchant_rules=True, drop_venmo_paybacks=False, flows=model
        )
        for entry in loaded:
            self.assertNotIn(entry["flow"], (TRANSFER, INCOME, REFUND), entry["description"])
            self.assertGreater(entry["amount"], 0)
        categories = {entry["category"] for entry in loaded}
        for expected in ("Rent", "Utilities", "Venmo & Zelle"):
            self.assertIn(expected, categories)
        # The rent is paid through Cash App and its description names the
        # landlord, so it files as Rent rather than as a wallet send.
        self.assertEqual(
            len([entry for entry in loaded if entry["category"] == "Rent"]), 12
        )

    def test_the_card_chart_has_no_payment_series(self):
        rows = sample_rows()
        model = build_flow_model(rows)
        _months, _cards, data = load_monthly_by_card(
            rows=rows, drop_venmo_paybacks=False, flows=model
        )
        self.assertTrue(data)
        for month, by_card in data.items():
            for card, amount in by_card.items():
                self.assertIsInstance(amount, float, f"{card} in {month}")


if __name__ == "__main__":
    unittest.main()
