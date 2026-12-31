"""Core Python checks for parsing, rules, filters, and aggregations."""

from __future__ import annotations

import unittest
from datetime import date
from pathlib import Path

from combine_statements import format_amount, parse_date, parse_money
from date_ranges import resolve_preset
from flow import build_flow_model
from import_mapping import (
    FileMapping,
    account_name_for_file,
    account_name_from_filename,
    import_statement_files,
    read_statement_dicts,
    suggest_columns,
)
from merchant_rules import match_merchant_rule
from plot_categories import aggregate, load_transactions, normalize_category
from plot_spending import load_monthly_by_card, moving_average

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "web" / "sample"


class ParseTests(unittest.TestCase):
    def test_dates_and_money(self):
        self.assertEqual(parse_date("04/01/2024"), "2024-04-01")
        self.assertEqual(parse_date("2024-04-01T14:39:46Z"), "2024-04-01")
        self.assertEqual(parse_money("- $520.00"), -520.0)
        self.assertEqual(parse_money("(12.34)"), -12.34)
        self.assertEqual(format_amount(-0.0), "0.00")

    def test_column_guess(self):
        mode, cols = suggest_columns(
            ["Transaction Date", "Posted Date", "Debit", "Credit", "Description"]
        )
        self.assertEqual(mode, "debit_credit")
        self.assertEqual(cols["debit"], "Debit")
        self.assertEqual(cols["transaction_date"], "Transaction Date")


class RuleAndRangeTests(unittest.TestCase):
    def test_merchant_rules(self):
        self.assertEqual(match_merchant_rule("COSTCO GAS #9"), "Gas")
        self.assertEqual(match_merchant_rule("COSTCO WHSE"), "Groceries")
        self.assertIsNone(match_merchant_rule("UNKNOWN SHOP"))

    def test_presets(self):
        today = date(2026, 12, 24)
        last_month = resolve_preset("last_month", today=today)
        self.assertEqual(last_month.start, date(2026, 11, 1))
        self.assertEqual(last_month.end, date(2026, 11, 30))
        ytd = resolve_preset("ytd", today=today)
        self.assertEqual(ytd.start, date(2026, 1, 1))
        self.assertEqual(ytd.end, today)

    def test_normalize_category(self):
        self.assertEqual(normalize_category("Dining"), "Restaurant")
        self.assertEqual(normalize_category(""), "Uncategorized")


class AccountNameTests(unittest.TestCase):
    def test_generic_filename_uses_headers(self):
        self.assertIsNone(account_name_from_filename("Account_activity.csv"))
        text = (
            "Date,Description,Amount,Category\n"
            "01/12/2026,WHOLEFDS ABQ #10791,42.18,Merchandise-Groceries\n"
            "01/13/2026,SMITHS FOOD #4496,31.07,Merchandise-Groceries\n"
        )
        headers, _rows = read_statement_dicts(text)
        self.assertEqual(account_name_for_file("Account_activity.csv", headers, text), "Amex")
        result = import_statement_files([("Account_activity.csv", text.encode("utf-8"))])
        self.assertEqual(result.reports[0].accounts, ["Amex"])
        self.assertTrue(all(tx.card == "Amex" for tx in result.transactions))

    def test_account_override_wins(self):
        text = (
            "Date,Description,Amount,Category\n"
            "01/12/2026,WHOLEFDS ABQ #10791,42.18,Merchandise-Groceries\n"
        )
        headers, _rows = read_statement_dicts(text)
        mode, cols = suggest_columns(headers)
        mapping = FileMapping(
            card="Brian Amex",
            amount_mode=mode,
            columns=cols,
            spend_only=True,
            invert_amount=False,
        )
        result = import_statement_files(
            [("Account_activity.csv", text.encode("utf-8"))],
            overrides={"Account_activity.csv": mapping},
        )
        self.assertEqual(result.reports[0].accounts, ["Brian Amex"])
        self.assertTrue(all(tx.card == "Brian Amex" for tx in result.transactions))


class SampleImportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        files = [(path.name, path.read_bytes()) for path in sorted(SAMPLE.glob("*.csv"))]
        if not files:
            raise unittest.SkipTest("sample CSVs missing")
        cls.result = import_statement_files(files)
        cls.rows = [
            {
                "card": tx.card,
                "card_last4": tx.card_last4,
                "transaction_date": tx.transaction_date,
                "posted_date": tx.posted_date,
                "description": tx.description,
                "amount": tx.amount,
                "category": tx.category,
                "source_file": tx.source_file,
            }
            for tx in cls.result.transactions
        ]

    def test_import_keeps_credits(self):
        # Credits are kept so a refund reduces the month it landed in; the
        # "not spending" prompt is what takes a card payment out of the totals.
        self.assertGreater(self.result.stats["final"], 0)
        self.assertTrue(any(float(row["amount"]) < 0 for row in self.rows))
        self.assertEqual(
            {report.status for report in self.result.reports},
            {"recognized"},
        )

    def test_category_and_card_aggregations(self):
        # The flow model decides which rows are spending, so the aggregations
        # are asked with it: a card payment is a transfer and is left out.
        flows = build_flow_model(self.rows)
        loaded = load_transactions(
            rows=self.rows,
            normalize=True,
            use_merchant_rules=True,
            drop_venmo_paybacks=False,
            flows=flows,
        )
        categories, totals, months, monthly = aggregate(loaded)
        self.assertTrue(months)
        self.assertIn("Groceries", totals)
        self.assertGreater(sum(totals.values()), 0)
        card_months, card_names, data = load_monthly_by_card(
            rows=self.rows, drop_venmo_paybacks=False, flows=flows
        )
        self.assertEqual(card_months, sorted(card_months))
        self.assertTrue(card_names)
        self.assertTrue(data)

    def test_moving_average(self):
        self.assertEqual(moving_average([1.0, 2.0, 3.0, 4.0], 3), [None, None, 2.0, 3.0])


if __name__ == "__main__":
    unittest.main()
