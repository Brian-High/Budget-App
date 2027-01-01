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

from cash_flow import build_cash_flow_model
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
    display_category_for,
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
            # A line that names a place to invest and reads like money into it
            # counts without the caller having to say which way the money went.
            self.assertTrue(looks_like_investment(line, direction="out"), line)
        # And the ones that name a place on their own count without a direction.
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
        ):
            self.assertTrue(looks_like_investment(line), line)

    def test_the_big_firms_count(self):
        for line in (
            "ROBINHOOD",
            "ROBINHOOD DEBITS",
            "Robinhood Funding",
            "FIDELITY",
            "FIDELITY ACCOUNT",
            "FIDELITY INVESTMENTS",
            "VANGUARD",
            "VANGUARD BUY INVESTMENT",
            "CHARLES SCHWAB",
            "SCHWAB BROKERAGE MONEYLINK",
            "E*TRADE",
            "MORGAN STANLEY",
            "TD AMERITRADE",
            "MERRILL",
            "MERRILL EDGE",
            "INTERACTIVE BROKERS",
            "IBKR",
            "WEBULL",
            "PUBLIC.COM",
            "SOFI INVEST",
            "ALLY INVEST",
            "WEALTHFRONT",
            "BETTERMENT",
            "ACORNS INVEST",
            "STASH TRANSFER",
            "M1 FINANCE",
            "COINBASE",
            "KRAKEN",
            "GEMINI",
            "CRYPTO.COM",
            "FUNDRISE",
            "EMPOWER",
            "T. ROWE PRICE",
            "EDWARD JONES",
            "JPMORGAN SELF-DIRECTED",
        ):
            self.assertTrue(looks_like_investment(line, direction="out"), line)

    def test_a_capital_one_360_withdrawal_to_robinhood_is_a_contribution(self):
        # The bank's own word for money leaving checking is "Withdrawal", which
        # at a broker would mean the opposite. The direction comes from the Type
        # column, so the description's word cannot veto a real contribution.
        for line in (
            "Withdrawal to ROBINHOOD",
            "WITHDRAWAL TO ROBINHOOD SECURITIES",
            "Withdrawal to Fidelity",
            "Withdrawal to VANGUARD",
            "WITHDRAWAL TO CHARLES SCHWAB",
            "Deposit to ROBINHOOD",
        ):
            self.assertTrue(looks_like_investment(line, direction="out"), line)
        # The same line arriving instead of leaving is money coming back.
        self.assertFalse(looks_like_investment("Withdrawal to ROBINHOOD", direction="in"))
        # And a card purchase at a payment app is spending, whatever its name.
        self.assertFalse(
            looks_like_investment("Debit Card Purchase - Cash App Cash App Ca", direction="out")
        )

    def test_an_insurance_premium_at_fidelity_is_not_investing(self):
        # The false positive the owner named: Fidelity is an insurer too.
        self.assertFalse(looks_like_investment("FIDELITY INSURANCE PREMIUM"))
        self.assertFalse(looks_like_investment("FIDELITY LIFE INSURANCE"))
        self.assertFalse(looks_like_investment("FIDELITY TITLE COMPANY"))
        self.assertTrue(looks_like_investment("FIDELITY INVESTMENTS TRANSFER"))
        self.assertTrue(looks_like_investment("FIDELITY ACH CONTRIBUTION"))

    def test_money_coming_back_out_is_not_a_contribution(self):
        for line in (
            "VANGUARD SELL",
            "SCHWAB DIVIDEND",
            "FIDELITY INVESTMENTS SALE",
            "COINBASE REDEMPTION",
        ):
            self.assertFalse(looks_like_investment(line), line)
            self.assertFalse(looks_like_investment(line, direction="out"), line)
        # A bank's "withdrawal" is money leaving checking, so it is a
        # contribution when the description names a firm.
        self.assertTrue(looks_like_investment("ROBINHOOD WITHDRAWAL", direction="out"))
        self.assertFalse(looks_like_investment("COINBASE WITHDRAWAL", direction="in"))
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


class CapitalOneTests(unittest.TestCase):
    """The owner's own statement layout, through the real importer."""

    STATEMENT = (
        "Account Number,Transaction Description,Transaction Date,Transaction Type,"
        "Transaction Amount,Balance\n"
        "3756,Withdrawal to ROBINHOOD,2026-01-03,Debit,250.00,4750.00\n"
        "3756,Robinhood Funding,2026-02-03,Debit,250.00,4500.00\n"
        "3756,ROBINHOOD DEBITS,2026-03-03,Debit,250.00,4250.00\n"
        "3756,Withdrawal to Fidelity,2026-01-14,Debit,300.00,4450.00\n"
        "3756,FIDELITY INVESTMENTS,2026-02-14,Debit,300.00,4150.00\n"
        "3756,VANGUARD BUY INVESTMENT,2026-01-20,Debit,150.00,4300.00\n"
        "3756,SCHWAB BROKERAGE MONEYLINK,2026-02-20,Debit,150.00,4000.00\n"
        "3756,Withdrawal to ROBINHOOD,2026-03-25,Credit,100.00,4100.00\n"
        "3756,Debit Card Purchase - Cash App Cash App Ca,2026-03-04,Debit,18.00,3982.00\n"
        "3756,FIDELITY INSURANCE PREMIUM,2026-03-05,Debit,180.00,3802.00\n"
        "3756,RENT PAYMENT PARK AVENUE APTS,2026-03-02,Debit,1850.00,1952.00\n"
        "3756,ACME CORP DIRECT DEP,2026-03-01,Credit,2875.44,3802.44\n"
    )

    @classmethod
    def setUpClass(cls):
        cls.rows = numbered([("3756_Checking.csv", cls.STATEMENT.encode())])
        cls.flows = build_flow_model(cls.rows)

    def find(self, description, direction="out"):
        return next(
            row
            for row in self.rows
            if row["description"] == description and row["direction"] == direction
        )

    def test_the_contributions_are_investing(self):
        for description in (
            "Withdrawal to ROBINHOOD",
            "Robinhood Funding",
            "ROBINHOOD DEBITS",
            "Withdrawal to Fidelity",
            "FIDELITY INVESTMENTS",
            "VANGUARD BUY INVESTMENT",
            "SCHWAB BROKERAGE MONEYLINK",
        ):
            row = self.find(description)
            self.assertEqual(self.flows.flow_for(row)["kind"], INVESTING, description)

    def test_the_money_coming_back_is_not(self):
        back = self.find("Withdrawal to ROBINHOOD", "in")
        self.assertNotEqual(self.flows.flow_for(back)["kind"], INVESTING)

    def test_ordinary_spending_is_still_spending(self):
        for description in (
            "Debit Card Purchase - Cash App Cash App Ca",
            "FIDELITY INSURANCE PREMIUM",
            "RENT PAYMENT PARK AVENUE APTS",
        ):
            row = self.find(description)
            self.assertEqual(self.flows.flow_for(row)["kind"], SPENDING, description)

    def test_the_contributions_reach_the_cash_flow_as_invested(self):
        model = build_cash_flow_model(
            rows=self.rows,
            flows=self.flows,
            category_for=display_category_for,
            is_off=lambda category: category in {"One-offs", INVESTING_CATEGORY},
        )
        # January 700, February 700, March 250.
        self.assertAlmostEqual(model["total_invested"], 1650.00, places=2)
        # The spending is the rent, the Cash App purchase and the premium.
        self.assertAlmostEqual(model["total_out"], 1850 + 18 + 180, places=2)
        self.assertAlmostEqual(model["total_in"], 2875.44 + 100, places=2)


if __name__ == "__main__":
    unittest.main()
