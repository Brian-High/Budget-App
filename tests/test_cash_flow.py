"""Cash flow: money in, money out, money invested, and what was left.

Mirrors the parts of ``web/test/cash_flow.test.js`` that this side implements.
The numbers here have to agree with the web app's, because both read the same
statements and the same flows.
"""

from __future__ import annotations

import unittest
from dataclasses import asdict
from pathlib import Path

from cash_flow import (
    IN,
    INVESTED,
    OUT,
    build_cash_flow_model,
    cash_side,
    month_detail,
    signed_amount,
)
from flow import INCOME, INVESTING, REFUND, SPENDING, TRANSFER, build_flow_model
from import_mapping import import_statement_files
from plot_categories import INVESTING_CATEGORY, display_category_for

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "web" / "sample"

DEFAULT_OFF = {"One-offs", INVESTING_CATEGORY}


def _parse_sample():
    records = [(p.name, p.read_bytes()) for p in sorted(SAMPLE.glob("*.csv"))]
    return [asdict(tx) for tx in import_statement_files(records).transactions]


class SideTests(unittest.TestCase):
    def test_a_transfer_is_on_neither_side(self):
        self.assertEqual(cash_side({"kind": TRANSFER}), "")
        self.assertEqual(cash_side(None), "")

    def test_income_and_refunds_are_money_in(self):
        self.assertEqual(cash_side({"kind": INCOME}), IN)
        self.assertEqual(cash_side({"kind": REFUND}), IN)

    def test_spending_is_money_out_and_investing_is_its_own_piece(self):
        self.assertEqual(cash_side({"kind": SPENDING}), OUT)
        self.assertEqual(cash_side({"kind": INVESTING}), INVESTED)

    def test_signed_amount(self):
        self.assertEqual(signed_amount({"amount": "-100"}, {"kind": INCOME}), 100)
        self.assertEqual(signed_amount({"amount": "100"}, {"kind": SPENDING}), -100)
        self.assertEqual(signed_amount({"amount": "100"}, {"kind": TRANSFER}), 0)


class SampleTotalsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = _parse_sample()
        cls.flows = build_flow_model(cls.rows)
        cls.model = cls.build()

    @classmethod
    def build(cls, **options):
        kwargs = {
            "rows": cls.rows,
            "flows": cls.flows,
            "category_for": display_category_for,
            "is_off": lambda category: category in DEFAULT_OFF,
        }
        kwargs.update(options)
        return build_cash_flow_model(**kwargs)

    def test_the_sample_year_adds_up(self):
        model = self.model
        self.assertEqual(model["month_count"], 12)
        self.assertAlmostEqual(model["total_in"], 24 * 2875.44 + 12 * 1.85, places=2)
        self.assertAlmostEqual(model["total_out"], 62282.37, places=2)
        self.assertAlmostEqual(model["total_invested"], 8400.00, places=2)
        self.assertAlmostEqual(model["net"], model["total_in"] - model["total_out"], places=6)
        self.assertAlmostEqual(model["savings_rate"], model["net"] / model["total_in"], places=9)

    def test_investing_counts_as_kept_not_spent(self):
        model = self.model
        # Kept is in less spending, so the 8400 of contributions is not
        # subtracted: if it were, the rate would fall by exactly its share.
        self.assertGreater(model["net"], 0)
        as_spent = self.build(investing_in_spending=True)
        self.assertAlmostEqual(as_spent["net"], model["net"] - model["total_invested"], places=6)
        self.assertLess(as_spent["savings_rate"], model["savings_rate"])
        # With the switch on it is money out, and no longer its own piece.
        self.assertEqual(as_spent["total_invested"], 0)
        self.assertAlmostEqual(
            as_spent["total_out"], model["total_out"] + model["total_invested"], places=6
        )

    def test_investing_is_not_in_the_spending_total(self):
        spending = sum(
            abs(float(row["amount"]))
            for row in self.rows
            if self.flows.flow_for(row)["kind"] == SPENDING
        )
        self.assertAlmostEqual(self.model["total_out"], spending, places=6)

    def test_the_month_detail_names_the_brokerages(self):
        detail = month_detail(self.model, "2026-12")
        self.assertAlmostEqual(detail["invested"], 700.00, places=2)

    def test_a_quiet_month_is_a_gap_not_a_missing_month(self):
        model = self.build(date_range=None)
        self.assertEqual(model["months"], sorted(model["months"]))
        self.assertEqual(len(model["months"]), 12)


if __name__ == "__main__":
    unittest.main()
