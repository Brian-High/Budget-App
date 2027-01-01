"""Investing: money moved into a brokerage is not spending.

Mirrors ``web/test/investing.test.js``. A row is ``investing`` when a bank debit
names a brokerage, a robo account or a retirement contribution; the row is filed
under the Investing category and kept out of the spending totals, which is the
default the web app's switch applies.
"""

from __future__ import annotations

import unittest
from dataclasses import asdict
from pathlib import Path

from flow import (
    INCOME,
    INVESTING,
    SPENDING,
    build_flow_model,
    flow_from_row,
)
from import_mapping import import_statement_files
from investing import investment_name, looks_like_investment
from plot_categories import (
    INVESTING_CATEGORY,
    aggregate,
    load_transactions,
)

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "web" / "sample"

BANK_HEADER = (
    "Account Number,Transaction Description,Transaction Date,Transaction Type,"
    "Transaction Amount,Balance"
)


def numbered(records):
    result = import_statement_files(records)
    return [asdict(tx) for tx in result.transactions]


def checking_csv(entries) -> bytes:
    body = [f"62913756,{description},{day},{kind},{amount},1000.00" for description, day, kind, amount in entries]
    return "\n".join([BANK_HEADER, *body, ""]).encode()


def sample_rows():
    records = [(p.name, p.read_bytes()) for p in sorted(SAMPLE.glob("*.csv"))]
    return numbered(records)


def bank(description, amount, day="2026-03-05"):
    return {
        "description": description,
        "amount": str(amount),
        "direction": "out" if float(amount) > 0 else "in",
        "account_kind": "bank",
        "transaction_date": day,
    }


class DetectionTests(unittest.TestCase):
    def test_a_brokerage_is_investing(self):
        for line in (
            "ROBINHOOD SECURITIES",
            "FIDELITY INVESTMENTS",
            "VANGUARD BUY",
            "CHARLES SCHWAB BROKERAGE",
            "E*TRADE TRANSFER",
            "WEBULL",
            "BETTERMENT",
            "WEALTHFRONT",
            "ACORNS INVEST",
            "STASH TRANSFER",
            "M1 FINANCE",
            "COINBASE",
            "MERRILL LYNCH",
            "TD AMERITRADE",
            "BROKERAGE TRANSFER",
            "ROTH IRA CONTRIBUTION",
            "401K CONTRIBUTION",
            "TRADITIONAL IRA DEPOSIT",
            "INVESTMENT ACCOUNT",
        ):
            self.assertTrue(looks_like_investment(line), line)

    def test_an_insurance_premium_at_fidelity_is_not_investing(self):
        # The false positive the owner named: Fidelity is an insurer too.
        self.assertFalse(looks_like_investment("FIDELITY INSURANCE PREMIUM"))
        self.assertFalse(looks_like_investment("FIDELITY LIFE INSURANCE"))
        self.assertFalse(looks_like_investment("FIDELITY TITLE COMPANY"))
        self.assertTrue(looks_like_investment("FIDELITY INVESTMENTS TRANSFER"))
        self.assertTrue(looks_like_investment("FIDELITY ACH CONTRIBUTION"))

    def test_money_coming_back_out_is_not_a_contribution(self):
        for line in (
            "ROBINHOOD WITHDRAWAL",
            "VANGUARD SELL",
            "SCHWAB DIVIDEND",
            "FIDELITY INVESTMENTS SALE",
            "COINBASE WITHDRAWAL",
        ):
            self.assertFalse(looks_like_investment(line), line)
        self.assertFalse(looks_like_investment("FIDELITY BROKERAGE FEE"))
        self.assertFalse(looks_like_investment("SCHWAB COMMISSION"))

    def test_an_ordinary_bill_is_never_investing(self):
        for line in (
            "RENT PAYMENT PARK AVENUE APTS",
            "CITY WATER UTILITY",
            "VERIZON WIRELESS",
            "KROGER #118",
            "AMEX EPAYMENT",
            "THE STASH HOTEL",
            "MERRILL STREET CAFE",
            "STASHHOUSE HOTEL",
        ):
            self.assertFalse(looks_like_investment(line), line)
        self.assertFalse(looks_like_investment(""))
        self.assertFalse(looks_like_investment(None))

    def test_the_brokerage_is_named(self):
        self.assertEqual(investment_name("ROBINHOOD SECURITIES"), "Robinhood")
        self.assertEqual(investment_name("FIDELITY INVESTMENTS"), "Fidelity Investments")
        self.assertEqual(investment_name("ROTH IRA CONTRIBUTION"), "")


class FlowTests(unittest.TestCase):
    def test_a_debit_to_a_brokerage_is_investing(self):
        self.assertEqual(flow_from_row(bank("ROBINHOOD SECURITIES", 250))[0], INVESTING)
        self.assertEqual(flow_from_row(bank("FIDELITY INVESTMENTS", 300))[0], INVESTING)
        self.assertEqual(flow_from_row(bank("ROTH IRA CONTRIBUTION", 150))[0], INVESTING)
        # Money arriving from a broker is a withdrawal: money coming back.
        self.assertEqual(flow_from_row(bank("ROBINHOOD SECURITIES", -250))[0], INCOME)
        # And an ordinary bill is still spending.
        self.assertEqual(flow_from_row(bank("RENT PAYMENT PARK AVENUE APTS", 1850))[0], SPENDING)

    def test_the_sample_contributions_are_detected(self):
        rows = sample_rows()
        model = build_flow_model(rows)
        invested = [row for row in rows if model.flow_for(row)["kind"] == INVESTING]
        self.assertEqual(len(invested), 36, "three a month for twelve months")
        self.assertEqual(model.counts[INVESTING], 36)
        self.assertEqual(
            sorted({row["description"] for row in invested}),
            ["FIDELITY INVESTMENTS", "ROBINHOOD SECURITIES", "ROTH IRA CONTRIBUTION"],
        )
        for row in invested:
            self.assertEqual(row["account_kind"], "bank")
            self.assertGreater(float(row["amount"]), 0, "every one is money leaving")


class TotalsTests(unittest.TestCase):
    def test_investing_is_filed_and_kept_out_of_the_spending(self):
        rows = sample_rows()
        flows = build_flow_model(rows)
        loaded = load_transactions(
            rows=rows, normalize=True, use_merchant_rules=True, drop_venmo_paybacks=False, flows=flows
        )
        invested = [entry for entry in loaded if entry["category"] == INVESTING_CATEGORY]
        self.assertEqual(len(invested), 36)
        for entry in invested:
            self.assertTrue(entry["category_off"], "off by default, as the web switch is")
        # And the totals leave them out.
        categories, totals, _months, _monthly = aggregate(loaded)
        self.assertNotIn(INVESTING_CATEGORY, categories)
        self.assertEqual(
            round(sum(totals.values()), 2),
            61742.37,
            "the spending total, with the 8400 of contributions left out",
        )

    def test_a_contribution_counts_when_every_row_is_asked_for(self):
        rows = sample_rows()
        flows = build_flow_model(rows)
        loaded = load_transactions(
            rows=rows,
            normalize=True,
            use_merchant_rules=True,
            drop_venmo_paybacks=False,
            flows=flows,
            include_non_spending=True,
        )
        invested = [entry for entry in loaded if entry["category"] == INVESTING_CATEGORY]
        self.assertEqual(len(invested), 36)
        self.assertEqual(round(sum(entry["amount"] for entry in invested), 2), 8400)


if __name__ == "__main__":
    unittest.main()
