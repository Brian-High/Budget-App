"""Repeating payments: one payee, one amount, one day of the month.

Mirrors ``web/test/repeating.test.js``. A payment that comes back every month at
about the same amount on about the same day is a series, and filing it saves a
rule — payee, amount range, day window — rather than an answer for every charge
from that payee. That is what makes a Venmo rent possible: the rent is one Venmo
send among two dozen, and only the rent should read as Rent.
"""

from __future__ import annotations

import unittest
from dataclasses import asdict
from datetime import date, timedelta
from pathlib import Path

from decisions import (
    count_decisions,
    decision_for,
    empty_decisions,
    export_decisions,
    import_decisions,
    list_decisions,
    normalize_decisions,
    remove_decision,
    set_merchant_decision,
    set_series_decision,
    set_transaction_decision,
)
from flow import build_flow_model
from import_mapping import import_statement_files
from repeating import (
    BIWEEKLY,
    DAY_WINDOW,
    INCOMING,
    OUTGOING,
    day_label,
    day_matches,
    day_offset,
    detect_series,
    is_worth_showing,
    list_series,
    merchant_key,
    repayment_suggestions,
    saved_rule_id,
    series_for_row,
    series_line,
    series_rule_for,
    series_rule_from,
    series_when,
)

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "web" / "sample"


def monthly(description: str, amount: float, *, day: int = 2, months: int = 12, start: int = 1):
    rows = []
    for month in range(start, start + months):
        rows.append(
            {
                "transaction_date": f"2026-{month:02d}-{day:02d}",
                "description": description,
                "amount": f"{amount:.2f}",
                "card": "Checking",
                "account_kind": "bank",
                "direction": "out",
            }
        )
    return rows


def numbered(rows):
    """Rows with the stable ids the web app gives them.

    The Python side does not number rows, so the test supplies the ids itself.
    A rule is keyed by payee and amount, so nothing here depends on their shape.
    """
    return [{**row, "tx_id": f"tx-{index}"} for index, row in enumerate(rows)]


def sample_rows():
    files = [(path.name, path.read_bytes()) for path in sorted(SAMPLE.glob("*.csv"))]
    result = import_statement_files(files)
    rows = []
    for tx in result.transactions:
        row = asdict(tx)
        if not row.get("account_kind"):
            for key in ("account_kind", "direction", "balance"):
                row.pop(key, None)
        rows.append(row)
    return rows


def sample_series():
    rows = sample_rows()
    flows = build_flow_model(rows)
    from flow import _tx_key

    return rows, flows, detect_series(rows, flow_for=lambda row: flows.flows.get(_tx_key(row)))


class PayeeTests(unittest.TestCase):
    def test_a_wallet_is_one_payee_however_the_bank_words_the_send(self):
        # This is the whole point: "every charge from Venmo" has to mean every
        # Venmo send, or the rent series has nothing to be narrower than.
        for text in (
            "VENMO PAYMENT TO MARCUS L",
            "VENMO PAYMENT TO R ELLISON",
            "Venmo *Sam Patel",
            "VENMO PAYMENT 8812",
        ):
            self.assertEqual(merchant_key(text), "VENMO", text)
        self.assertEqual(merchant_key("ZELLE TO LANDLORD"), "ZELLE")
        self.assertEqual(merchant_key("CASH APP*COFFEE"), "CASH APP")
        self.assertNotEqual(merchant_key("VENMORE STUDIO"), "VENMO")


class DetectionTests(unittest.TestCase):
    def test_a_payment_that_comes_back_every_month_is_a_series(self):
        series = detect_series(monthly("VENMO PAYMENT TO R ELLISON", 1850))
        self.assertEqual(len(series), 1)
        rent = series[0]
        self.assertEqual(rent["payee_key"], "VENMO")
        self.assertEqual(rent["cadence"], "monthly")
        self.assertEqual(rent["amount"], 1850)
        self.assertEqual(rent["day"], 2)
        self.assertEqual(rent["count"], 12)
        self.assertEqual(rent["first"], "2026-01-02")
        self.assertEqual(series_when(rent), "about $1,850 · around the 2nd · 12 payments")
        self.assertEqual(series_line(rent), "Venmo · about $1,850 · around the 2nd · 12 payments")

    def test_two_series_from_one_payee_stay_two_series(self):
        # The case the owner named: rent on the 1st at $1,200 and a utilities
        # split on the 15th at $45. One payee, two payments, two answers.
        rows = monthly("VENMO PAYMENT TO LANDLORD", 1200, day=1) + monthly(
            "VENMO PAYMENT TO ROOMMATE", 45, day=15
        )
        series = detect_series(rows)
        self.assertEqual(len(series), 2, "the two payments are not merged")
        self.assertEqual(sorted(entry["amount"] for entry in series), [45, 1200])
        self.assertEqual(sorted(entry["day"] for entry in series), [1, 15])
        for row in numbered(rows):
            hits = [entry for entry in series if series_for_row([entry], row)]
            self.assertEqual(len(hits), 1, f"{row['description']} on {row['transaction_date']}")

    def test_a_small_change_in_the_amount_is_still_the_same_payment(self):
        rows = monthly("CITY WATER UTILITY", 46.8)
        amounts = [46.8, 51.6, 49.2]
        for index, row in enumerate(rows):
            row["amount"] = f"{amounts[index % 3]:.2f}"
        series = detect_series(rows)
        self.assertEqual(len(series), 1, "the utility bill is one series, not three")
        self.assertEqual(series[0]["count"], 12)
        self.assertAlmostEqual(series[0]["amount"], 49.2, places=2)

    def test_two_very_different_amounts_at_one_payee_are_never_one_band(self):
        rows = monthly("VENMO PAYMENT TO ROOMMATE", 45)
        for index, row in enumerate(rows):
            row["amount"] = f"{[45, 52, 59][index % 3]:.2f}"
        self.assertEqual(detect_series(rows), [], "a band that wide is not a repeating payment")

    def test_a_day_outside_the_window_is_not_the_series(self):
        self.assertTrue(day_matches("2026-03-06", 2), "four days is the edge")
        self.assertFalse(day_matches("2026-03-07", 2), "five days is not")
        self.assertEqual(DAY_WINDOW, 4)

    def test_month_end_is_clamped_so_februarys_28th_is_the_31st(self):
        self.assertEqual(day_offset("2026-02-28", 31), 0)
        self.assertEqual(day_offset("2026-04-30", 31), 0)
        self.assertEqual(day_offset("2026-02-27", 31), 1)
        self.assertTrue(day_matches("2026-02-24", 31))
        self.assertFalse(day_matches("2026-02-23", 31))
        self.assertEqual(day_label(31), "month end")
        self.assertEqual(day_label(2), "the 2nd")
        self.assertEqual(day_label(22), "the 22nd")
        self.assertEqual(day_label(11), "the 11th")

    def test_a_series_whose_day_lands_on_month_end_is_detected(self):
        dates = ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30"]
        rows = [
            {
                "transaction_date": day,
                "description": "MORTGAGE PAYMENT",
                "amount": "2100.00",
                "card": "Checking",
                "account_kind": "bank",
                "direction": "out",
            }
            for day in dates
        ]
        series = detect_series(rows)
        self.assertEqual(len(series), 1)
        self.assertEqual(series[0]["count"], 6)
        self.assertIn(series[0]["day"], (30, 31))

    def test_two_months_is_not_a_habit_and_a_gap_is_allowed(self):
        self.assertEqual(detect_series(monthly("NETFLIX.COM", 15.49, months=2)), [])
        rows = [row for row in monthly("NETFLIX.COM", 15.49) if not row["transaction_date"].startswith("2026-06")]
        series = detect_series(rows)
        self.assertEqual(len(series), 1)
        self.assertEqual(series[0]["count"], 11)

    def test_a_shop_visited_several_times_a_month_is_not_a_bill(self):
        # Four groceries a month, a different total each time, one of them near
        # the same day every month. The same charge does not come back, so it is
        # not a series however regular the visit looks.
        rows = []
        for month in range(1, 13):
            for day, base in ((3, 82.4), (9, 61.2), (17, 47.8), (24, 96.1)):
                rows.append(
                    {
                        "transaction_date": f"2026-{month:02d}-{day:02d}",
                        "description": "KROGER #118",
                        "amount": f"{base + month * 1.37 + day * 0.11:.2f}",
                        "card": "Checking",
                    }
                )
        self.assertEqual(detect_series(rows), [])

    def test_biweekly_pay_is_a_series_too(self):
        start = date(2026, 1, 2)
        rows = [
            {
                "transaction_date": (start + timedelta(days=index * 14)).isoformat(),
                "description": "ACME CORP DIRECT DEP",
                "amount": "2875.44",
                "card": "Checking",
                "account_kind": "bank",
                "direction": "in",
            }
            for index in range(10)
        ]
        series = detect_series(rows)
        self.assertEqual(len(series), 1)
        self.assertEqual(series[0]["cadence"], BIWEEKLY)
        self.assertEqual(series[0]["count"], 10)
        self.assertEqual(series_when(series[0]), "about $2,875 · every two weeks · 10 payments")

    def test_an_annual_charge_is_a_series(self):
        rows = [
            {
                "transaction_date": f"{year}-03-14",
                "description": "STATE FARM INSURANCE",
                "amount": "1180.00",
                "card": "Checking",
                "account_kind": "bank",
                "direction": "out",
            }
            for year in (2024, 2025, 2026)
        ]
        series = detect_series(rows)
        self.assertEqual(len(series), 1)
        self.assertEqual(series[0]["cadence"], "annual")
        self.assertEqual(series[0]["count"], 3)

    def test_a_transfer_or_a_card_payment_is_not_offered_as_an_expense(self):
        rows = monthly("TRANSFER TO SAVINGS", 400)
        flows = build_flow_model(rows)
        from flow import _tx_key

        self.assertEqual(
            detect_series(rows, flow_for=lambda row: flows.flows.get(_tx_key(row))), []
        )
        self.assertEqual(len(detect_series(rows)), 1, "without the flows it is just a row")


class RuleTests(unittest.TestCase):
    def test_the_rule_is_the_series_own_numbers_and_a_little_wider(self):
        rent = detect_series(monthly("VENMO PAYMENT TO R ELLISON", 1850))[0]
        rule = series_rule_from(rent)
        self.assertEqual(rule["payee"], "VENMO")
        self.assertEqual(rule["cadence"], "monthly")
        self.assertEqual(rule["amount_cents"], 185000)
        self.assertEqual(rule["day"], 2)
        self.assertEqual(rule["window"], DAY_WINDOW)
        # 5% of $1,850, so next month's increase still lands in the category.
        self.assertEqual(rule["low_cents"], 175750)
        self.assertEqual(rule["high_cents"], 194250)

    def test_the_saved_rule_covers_the_series_and_nothing_else_from_the_payee(self):
        rows = numbered(
            monthly("VENMO PAYMENT TO R ELLISON", 1850) + monthly("VENMO PAYMENT TO ROOMMATE", 45, day=15)
        )
        rent = detect_series(rows)[0]
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        for row in rows:
            covered = series_rule_for(decisions, row) is not None
            self.assertEqual(covered, row["description"] == "VENMO PAYMENT TO R ELLISON", row)

    def test_a_saved_rule_applies_to_a_charge_there_was_no_detection_for(self):
        # Next month's rent, uploaded on its own: one charge, nothing to detect
        # from, and the rule still files it.
        rent = detect_series(monthly("VENMO PAYMENT TO R ELLISON", 1850))[0]
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        next_month = {
            "tx_id": "future-1",
            "transaction_date": "2027-01-04",
            "description": "VENMO PAYMENT TO R ELLISON",
            "amount": "1885.00",
            "card": "Checking",
            "account_kind": "bank",
        }
        self.assertEqual(decision_for(decisions, next_month)["category"], "Rent")
        self.assertTrue(decision_for(decisions, next_month)["from_series"])
        other = {**next_month, "tx_id": "future-2", "amount": "45.00", "transaction_date": "2027-01-15"}
        self.assertEqual(decision_for(decisions, other)["category"], "")

    def test_a_single_charge_edit_outranks_the_series_which_outranks_the_merchant(self):
        rows = numbered(monthly("VENMO PAYMENT TO R ELLISON", 1850))
        rent = detect_series(rows)[0]
        decisions = set_merchant_decision(
            empty_decisions(), "VENMO PAYMENT TO R ELLISON", {"category": "Venmo & Zelle"}
        )
        self.assertEqual(decision_for(decisions, rows[0])["category"], "Venmo & Zelle")
        decisions = set_series_decision(decisions, rent, {"category": "Rent"})
        self.assertEqual(decision_for(decisions, rows[0])["category"], "Rent", "the series wins")
        self.assertTrue(decision_for(decisions, rows[0])["from_series"])
        decisions = set_transaction_decision(decisions, rows[0], {"category": "Housing"})
        self.assertEqual(decision_for(decisions, rows[0])["category"], "Housing", "the one-off wins")
        self.assertEqual(decision_for(decisions, rows[1])["category"], "Rent")

    def test_filing_the_same_series_twice_replaces_the_rule(self):
        rent = detect_series(monthly("VENMO PAYMENT TO R ELLISON", 1850))[0]
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        decisions = set_series_decision(decisions, rent, {"category": "Housing"})
        self.assertEqual(len(decisions["series"]), 1)
        self.assertEqual(decisions["series"][rent["id"]]["category"], "Housing")
        self.assertEqual(saved_rule_id(decisions, rent), rent["id"])

    def test_a_rule_can_be_taken_back(self):
        rent = detect_series(monthly("VENMO PAYMENT TO R ELLISON", 1850))[0]
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        back = remove_decision(decisions, "series", rent["id"])
        self.assertEqual(back["series"], {})
        self.assertEqual(count_decisions(back), 0)

    def test_a_series_rule_survives_the_backup_round_trip(self):
        rent = detect_series(monthly("VENMO PAYMENT TO R ELLISON", 1850))[0]
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        payload = export_decisions(decisions)
        back = import_decisions(payload)
        self.assertTrue(back["ok"])
        self.assertEqual(back["decisions"]["series"], decisions["series"])
        self.assertEqual(
            decision_for(back["decisions"], monthly("VENMO PAYMENT TO R ELLISON", 1850)[0])["category"],
            "Rent",
        )

    def test_a_broken_series_rule_is_dropped(self):
        decisions, dropped = normalize_decisions(
            {
                "series": {
                    "good": {"payee": "VENMO", "lowCents": 175000, "highCents": 195000, "day": 2, "window": 4, "category": "Rent"},
                    "noPayee": {"lowCents": 1, "highCents": 2, "category": "Rent"},
                    "noAnswer": {"payee": "VENMO", "lowCents": 1, "highCents": 2},
                    "inverted": {"payee": "VENMO", "lowCents": 200000, "highCents": 100000, "category": "Rent"},
                    "notAnObject": "nope",
                }
            }
        )
        self.assertEqual(list(decisions["series"]), ["good"])
        self.assertEqual(decisions["series"]["good"]["cadence"], "monthly")
        self.assertEqual(dropped, 4)

    def test_a_series_rule_is_listed_in_your_changes(self):
        rent = detect_series(monthly("VENMO PAYMENT TO R ELLISON", 1850))[0]
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        rows = list_decisions(decisions)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["kind"], "series")
        self.assertEqual(rows[0]["category"], "Rent")
        self.assertEqual(rows[0]["payee"], "VENMO")


class SampleTests(unittest.TestCase):
    def test_the_samples_rent_is_a_cash_app_series_and_the_half_is_one_too(self):
        _rows, _flows, series = sample_series()
        rent = next(
            entry for entry in series if entry.get("direction", OUTGOING) == OUTGOING and entry["payee_key"] == "CASH APP"
        )
        half = next(entry for entry in series if entry.get("direction") == INCOMING and entry["amount"] == 925)
        split = next(
            entry
            for entry in series
            if entry.get("direction", OUTGOING) == OUTGOING
            and entry["payee_key"] == "VENMO"
            and entry["amount"] < 1000
        )
        self.assertEqual(rent["count"], 12)
        self.assertEqual(rent["amount"], 1850)
        self.assertEqual(rent["day"], 2)
        self.assertEqual(half["count"], 12)
        self.assertEqual(half["day"], 3)
        self.assertEqual(half["payee_key"], "VENMO")
        self.assertEqual(split["count"], 12)
        self.assertEqual(split["amount"], 45)
        self.assertEqual(split["day"], 15)
        # The list is the bills, plus the money coming in that looks like a
        # repayment. A paycheque and a month of interest are repeating and are
        # not on it.
        self.assertEqual(
            [series_line(entry) for entry in list_series(series)],
            [
                "Cash App · about $1,850 · around the 2nd · 12 payments",
                "Venmo from J Kim · about $925 · around the 3rd · 12 payments",
                "Verizon Wireless · about $95 · around the 11th · 12 payments",
                "City Water Utility · about $49 · around the 9th · 12 payments",
                "Venmo · about $45 · around the 15th · 12 payments",
            ],
        )

    def test_the_roommates_half_is_offered_as_a_repayment_never_applied(self):
        rows, _flows, series = sample_series()
        hints = repayment_suggestions(series)
        self.assertEqual(len(hints), 1, "one suggestion, for the one half")
        hint = hints[0]
        self.assertEqual(hint["series"]["amount"], 925)
        self.assertEqual(hint["bill"]["payee_key"], "CASH APP")
        self.assertEqual(hint["bill"]["amount"], 1850)
        self.assertEqual(hint["share"], 2, "it is half the rent")
        # Offering is not applying: nothing is filed until the visitor says so.
        decisions = empty_decisions()
        self.assertEqual([row for row in rows if series_rule_for(decisions, row) is not None], [])

    def test_filing_the_samples_rent_leaves_the_other_venmo_sends_alone(self):
        from plot_categories import load_transactions

        rows, flows, series = sample_series()
        rent = next(entry for entry in series if entry["payee_key"] == "CASH APP")
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        loaded = load_transactions(
            rows=rows, normalize=True, use_merchant_rules=True, drop_venmo_paybacks=False, flows=flows, decisions=decisions
        )
        filed = [row for row in loaded if row["category"] == "Rent"]
        self.assertEqual(len(filed), 12, "the rent is filed as Rent")
        self.assertTrue(all(float(row["amount"]) == 1850 for row in filed))
        venmo = [row for row in loaded if merchant_key(row["description"]) == "VENMO"]
        self.assertEqual(len(venmo), 24, "the split and the friend are still Venmo & Zelle")
        self.assertTrue(all(row["category"] == "Venmo & Zelle" for row in venmo))


if __name__ == "__main__":
    unittest.main()


class AppWiringTests(unittest.TestCase):
    """The Python app offers the same list the web app draws."""

    def test_the_block_is_on_every_spending_page(self):
        source = (ROOT / "app.py").read_text(encoding="utf-8")
        # One call at the end of the spending pages, so By category, By card and
        # Category averages all offer it.
        self.assertIn("repeating_payments_block(rows)", source)
        body = source[source.index("def repeating_payments_block") : source.index("if __name__")]
        for expected in ("Repeating payments", "detect_series", "set_series_decision", "saved_rule_id"):
            self.assertIn(expected, body)

    def test_the_block_finds_the_samples_five_listed_series(self):
        rows = sample_rows()
        flows = build_flow_model(rows)
        from flow import _tx_key

        series = detect_series(rows, flow_for=lambda row: flows.flows.get(_tx_key(row)))
        shown = [series_line(entry) for entry in list_series(series)]
        self.assertEqual(
            shown,
            [
                "Cash App · about $1,850 · around the 2nd · 12 payments",
                "Venmo from J Kim · about $925 · around the 3rd · 12 payments",
                "Verizon Wireless · about $95 · around the 11th · 12 payments",
                "City Water Utility · about $49 · around the 9th · 12 payments",
                "Venmo · about $45 · around the 15th · 12 payments",
            ],
        )


class PipelineTests(unittest.TestCase):
    """A saved series rule reaches the rows, and a one-off edit still wins."""

    def test_a_series_rule_reaches_the_loaded_rows(self):
        from plot_categories import aggregate, load_transactions

        rows = numbered(monthly("VENMO PAYMENT TO R ELLISON", 1850))
        rent = detect_series(rows)[0]
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        loaded = load_transactions(
            rows=rows, normalize=True, use_merchant_rules=True, drop_venmo_paybacks=False, decisions=decisions
        )
        self.assertEqual(len(loaded), 12)
        self.assertTrue(all(row["category"] == "Rent" for row in loaded))
        self.assertTrue(all(row["decided"] for row in loaded))
        _categories, totals, _months, _monthly = aggregate(loaded)
        self.assertAlmostEqual(totals["Rent"], 1850 * 12, places=2)

    def test_a_one_off_edit_still_wins_over_the_rule_in_the_pipeline(self):
        from plot_categories import load_transactions

        rows = numbered(monthly("VENMO PAYMENT TO R ELLISON", 1850))
        rent = detect_series(rows)[0]
        decisions = set_series_decision(empty_decisions(), rent, {"category": "Rent"})
        decisions = set_transaction_decision(decisions, rows[0], {"category": "One-offs"})
        loaded = load_transactions(
            rows=rows, normalize=True, use_merchant_rules=True, drop_venmo_paybacks=False, decisions=decisions
        )
        by_date = {row["date"]: row["category"] for row in loaded}
        self.assertEqual(by_date["2026-01-02"], "One-offs", "the visitor's own answer wins")
        self.assertEqual(by_date["2026-02-02"], "Rent", "the rest of the series follows the rule")

    def test_a_hidden_series_rule_takes_its_charges_out(self):
        from plot_categories import load_transactions

        rows = numbered(monthly("VENMO PAYMENT TO R ELLISON", 1850))
        rent = detect_series(rows)[0]
        decisions = set_series_decision(empty_decisions(), rent, {"hidden": True})
        # Every row is hidden, so the pipeline has nothing left to total.
        with self.assertRaises(ValueError):
            load_transactions(
                rows=rows, normalize=True, use_merchant_rules=True, drop_venmo_paybacks=False, decisions=decisions
            )


class RepaymentTests(unittest.TestCase):
    """Money coming back: it reduces what it paid for, and is not income."""

    def _half(self):
        rows = sample_rows()
        half = next(row for row in rows if row["description"] == "VENMO PAYMENT FROM J KIM")
        return rows, half

    def test_a_repayment_carries_the_category_it_pays_back(self):
        rows, half = self._half()
        target = {**half, "tx_id": "tx-half"}
        decisions = set_transaction_decision(
            empty_decisions(), target, {"flow": "repayment", "repaymentFor": "Rent"}
        )
        decision = decision_for(decisions, target)
        self.assertEqual(decision["flow"], "repayment")
        self.assertEqual(decision["repaymentFor"], "Rent")
        # A repayment is not a category: it is filed against the bill.
        self.assertEqual(decision["category"], "")

    def test_leaving_repayment_clears_the_target(self):
        _rows, half = self._half()
        target = {**half, "tx_id": "tx-half"}
        decisions = set_transaction_decision(
            empty_decisions(), target, {"flow": "repayment", "repaymentFor": "Rent"}
        )
        decisions = set_transaction_decision(decisions, target, {"flow": "income"})
        self.assertEqual(decisions["tx"]["tx-half"]["repaymentFor"], "")
        self.assertEqual(decision_for(decisions, target)["flow"], "income")

    def test_a_repayment_with_no_target_is_dropped(self):
        # It would take the money out of income and put it nowhere.
        decisions, dropped = normalize_decisions({"tx": {"t1": {"flow": "repayment"}}})
        self.assertNotIn("t1", decisions["tx"])
        self.assertEqual(dropped, 1)

    def test_a_repayment_survives_the_backup_round_trip(self):
        _rows, half = self._half()
        target = {**half, "tx_id": "tx-half"}
        decisions = set_transaction_decision(
            empty_decisions(), target, {"flow": "repayment", "repaymentFor": "Rent"}
        )
        back = import_decisions(export_decisions(decisions))
        self.assertTrue(back["ok"])
        self.assertEqual(back["decisions"]["tx"]["tx-half"]["repaymentFor"], "Rent")

    def test_a_repayment_reduces_its_category_for_the_month(self):
        from plot_categories import aggregate, load_transactions

        rows, _half = self._half()
        rows = [{**row, "tx_id": f"tx-{index}"} for index, row in enumerate(rows)]
        # The series rule, not a one-off: a repayment comes back every month, so
        # the rule is what covers all twelve.
        series = detect_series(
            rows, flow_for=lambda row: build_flow_model(rows).flow_for(row)
        )
        half = next(entry for entry in series if entry.get("direction") == INCOMING and entry["amount"] == 925)
        decisions = set_series_decision(empty_decisions(), half, {"flow": "repayment", "repaymentFor": "Rent"})
        flows = build_flow_model(
            rows,
            flow_for=lambda row: decision_for(decisions, row)["flow"],
            repayment_for=lambda row: decision_for(decisions, row)["repaymentFor"],
        )
        loaded = load_transactions(
            rows=rows, normalize=True, use_merchant_rules=True, drop_venmo_paybacks=False, flows=flows, decisions=decisions
        )
        rent = [row for row in loaded if row["category"] == "Rent"]
        charges = [row for row in rent if row["amount"] > 0]
        credits = [row for row in rent if row["amount"] < 0]
        self.assertEqual(len(charges), 12)
        self.assertEqual(len(credits), 12)
        self.assertTrue(all(row["amount"] == -925 for row in credits))
        self.assertTrue(all(row["repayment_for"] == "Rent" for row in credits))
        _categories, totals, _months, _monthly = aggregate(loaded)
        self.assertAlmostEqual(totals["Rent"], 12 * 925, places=2)

    def test_repayments_beyond_the_category_net_to_a_credit(self):
        from plot_categories import aggregate, load_transactions

        rows, _half = self._half()
        rows = [{**row, "tx_id": f"tx-{index}"} for index, row in enumerate(rows)]
        credits = [row for row in rows if row["description"] == "VENMO PAYMENT FROM J KIM"]
        rent = [row for row in rows if row["description"] == "CASH APP*PARK AVENUE APTS RENT"]
        repay_ids = {row["tx_id"] for row in credits} | {row["tx_id"] for row in rent[:6]}
        flows = build_flow_model(
            rows,
            flow_for=lambda row: "repayment" if row["tx_id"] in repay_ids else "",
            repayment_for=lambda row: "Rent" if row["tx_id"] in repay_ids else "",
        )
        loaded = load_transactions(
            rows=rows, normalize=True, use_merchant_rules=True, drop_venmo_paybacks=False, flows=flows
        )
        categories, totals, _months, _monthly = aggregate(loaded)
        self.assertIn("Rent", categories, "the category is still there")
        self.assertLess(totals["Rent"], 0, "negative, and still shown")

    def test_an_incoming_series_can_be_filed_as_a_repayment(self):
        _rows, _flows, series = sample_series()
        half = next(entry for entry in series if entry.get("direction") == INCOMING and entry["amount"] == 925)
        decisions = set_series_decision(empty_decisions(), half, {"flow": "repayment", "repaymentFor": "Rent"})
        rule = decisions["series"][half["id"]]
        self.assertEqual(rule["flow"], "repayment")
        self.assertEqual(rule["repaymentFor"], "Rent")
        self.assertEqual(rule["direction"], "in")
        # A future charge with nothing to detect from: the rule still files it.
        future = {
            "tx_id": "future",
            "transaction_date": "2027-01-04",
            "description": "VENMO PAYMENT FROM J KIM",
            "amount": "-925.00",
            "card": "Checking",
            "account_kind": "bank",
        }
        decision = decision_for(decisions, future)
        self.assertEqual(decision["flow"], "repayment")
        self.assertEqual(decision["repaymentFor"], "Rent")
        self.assertTrue(decision["from_series_flow"])

    def test_a_repayment_series_outranks_a_merchant_and_a_charge_outranks_both(self):
        _rows, _flows, series = sample_series()
        half = next(entry for entry in series if entry.get("direction") == INCOMING and entry["amount"] == 925)
        credit = {
            "tx_id": "tx-half",
            "transaction_date": "2026-12-03",
            "description": "VENMO PAYMENT FROM J KIM",
            "amount": "-925.00",
            "card": "Checking",
            "account_kind": "bank",
        }
        decisions = set_series_decision(empty_decisions(), half, {"flow": "repayment", "repaymentFor": "Rent"})
        decisions = set_merchant_decision(decisions, "VENMO PAYMENT FROM J KIM", {"hidden": True})
        self.assertEqual(decision_for(decisions, credit)["flow"], "repayment")
        self.assertEqual(decision_for(decisions, credit)["repaymentFor"], "Rent")
        decisions = set_transaction_decision(decisions, credit, {"flow": "income"})
        self.assertEqual(decision_for(decisions, credit)["flow"], "income")
        self.assertEqual(decision_for(decisions, credit)["repaymentFor"], "")
