"""Bank (checking / savings) statement checks.

Mirrors ``web/test/bank_accounts.test.js``. The two rules the module exists for:
an account number never travels further than its last four digits, and every
bank row carries an explicit direction rather than a sign to interpret.
"""

from __future__ import annotations

import unittest
from pathlib import Path

from flow import build_flow_model
from bank_accounts import (
    BANK,
    CARD,
    IN,
    OUT,
    bank_account_name,
    detect_account_kind,
    direction_for_amount,
    direction_from_type,
    is_bank_row,
    mask_account_number,
    mask_csv_account_numbers,
    spending_rows,
)
from combine_statements import Transaction
from import_mapping import import_statement_files, suggest_columns
from plot_categories import load_transactions

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "web" / "sample"

OWNER_HEADER = (
    "Account Number,Transaction Description,Transaction Date,Transaction Type,"
    "Transaction Amount,Balance"
)
OWNER_ROWS = [
    ("62913756", "ACME CORP DIRECT DEP", "2026-01-01", "Credit", "2875.44", "6287.99"),
    ("62913756", "VENMO PAYMENT TO R ELLISON", "2026-01-02", "Debit", "1850.00", "4437.99"),
    ("62913756", "KROGER #118", "2026-01-05", "Debit", "90.45", "4347.54"),
    ("62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-08", "Debit", "616.55", "3730.99"),
    ("62913756", "INTEREST PAYMENT", "2026-01-28", "Credit", "1.85", "3732.84"),
]


def owner_csv(rows=OWNER_ROWS, delimiter=","):
    body = "\n".join(delimiter.join(row) for row in rows)
    return "\n".join([OWNER_HEADER.replace(",", delimiter), body, ""])


def import_one(name, text):
    return import_statement_files([(name, text.encode("utf-8"))])


class DetectionTests(unittest.TestCase):
    def test_owner_export_is_a_bank_account(self):
        headers = OWNER_HEADER.split(",")
        kind, reason = detect_account_kind(headers=headers)
        self.assertEqual(kind, BANK)
        self.assertEqual(reason, "balance column")

    def test_other_bank_layouts(self):
        cases = [
            (["Date", "Description", "Deposit", "Withdrawal", "Balance"], BANK),
            (["Transaction Date", "Description", "Debit", "Credit", "Balance"], BANK),
            (["Date", "Description", "Amount", "Balance"], BANK),
            (["Date", "Description", "Money Out", "Money In"], BANK),
            (["Transaction Date", "Posted Date", "Card No.", "Description", "Debit", "Credit"], CARD),
            (["Trans. Date", "Post Date", "Description", "Amount", "Category"], CARD),
            (["Date", "Description", "Amount", "Balance Due"], CARD),
        ]
        for headers, expected in cases:
            kind, _reason = detect_account_kind(headers=headers)
            self.assertEqual(kind, expected, ", ".join(headers))

    def test_a_type_column_only_makes_a_bank_when_its_values_say_so(self):
        headers = ["Transaction Date", "Post Date", "Description", "Type", "Amount"]
        chase = [{"Type": "Sale"}, {"Type": "Return"}]
        self.assertEqual(detect_account_kind(headers=headers, rows=chase)[0], CARD)
        bank = [{"Type": "Debit"}, {"Type": "Credit"}, {"Type": "Debit"}]
        self.assertEqual(detect_account_kind(headers=headers, rows=bank)[0], BANK)

    def test_column_guess_finds_the_balance_and_the_type(self):
        mode, cols = suggest_columns(OWNER_HEADER.split(","))
        self.assertEqual(mode, "single")
        self.assertEqual(cols["balance"], "Balance")
        self.assertEqual(cols["direction"], "Transaction Type")
        self.assertEqual(cols["card_last4"], "Account Number")


class SignTests(unittest.TestCase):
    def test_types_become_out_and_in_whatever_the_sign(self):
        text = "\n".join(
            [
                OWNER_HEADER,
                "62913756,GROCERY,2026-01-05,Debit,90.45,4347.54",
                "62913756,PAYROLL,2026-01-06,Credit,2875.44,7222.98",
                "62913756,REFUND,2026-01-07,Debit,-12.00,7210.98",
                "62913756,PAYMENT,2026-01-08,Credit,-100.00,7110.98",
                "",
            ]
        )
        rows = {row.description: row for row in import_one("Checking.csv", text).transactions}
        self.assertEqual((rows["GROCERY"].direction, rows["GROCERY"].amount), (OUT, "90.45"))
        self.assertEqual((rows["PAYROLL"].direction, rows["PAYROLL"].amount), (IN, "-2875.44"))
        self.assertEqual((rows["REFUND"].direction, rows["REFUND"].amount), (OUT, "12.00"))
        self.assertEqual((rows["PAYMENT"].direction, rows["PAYMENT"].amount), (IN, "-100.00"))

    def test_signed_amount_without_a_type(self):
        text = "\n".join(
            [
                "Date,Description,Amount,Balance",
                "2026-01-05,GROCERY,90.45,4347.54",
                "2026-01-06,PAYROLL,-2875.44,7222.98",
                "",
            ]
        )
        rows = {row.description: row for row in import_one("Checking.csv", text).transactions}
        self.assertEqual((rows["GROCERY"].direction, rows["GROCERY"].amount), (OUT, "90.45"))
        self.assertEqual((rows["PAYROLL"].direction, rows["PAYROLL"].amount), (IN, "-2875.44"))

    def test_withdrawal_and_deposit_columns(self):
        text = "\n".join(
            [
                "Date,Description,Deposit,Withdrawal,Balance",
                "2026-01-05,GROCERY,,90.45,4347.54",
                "2026-01-06,PAYROLL,2875.44,,7222.98",
                "",
            ]
        )
        rows = {row.description: row for row in import_one("Checking.csv", text).transactions}
        self.assertEqual((rows["GROCERY"].direction, rows["GROCERY"].amount), (OUT, "90.45"))
        self.assertEqual((rows["PAYROLL"].direction, rows["PAYROLL"].amount), (IN, "-2875.44"))

    def test_direction_helpers(self):
        self.assertEqual(direction_from_type("Debit"), OUT)
        self.assertEqual(direction_from_type("Withdrawal"), OUT)
        self.assertEqual(direction_from_type("Credit"), IN)
        self.assertEqual(direction_from_type("Deposit"), IN)
        self.assertEqual(direction_from_type("Credit Card Payment"), OUT)
        self.assertEqual(direction_from_type("Sale"), "")
        self.assertEqual(direction_for_amount(20), OUT)
        self.assertEqual(direction_for_amount(-20), IN)
        self.assertEqual(direction_for_amount(0), "")


class MaskingTests(unittest.TestCase):
    def test_last_four_only(self):
        self.assertEqual(mask_account_number("62913756"), "3756")
        self.assertEqual(mask_account_number("6291-3756"), "3756")
        self.assertEqual(mask_account_number("3756"), "3756")
        self.assertEqual(mask_account_number(""), "")
        self.assertEqual(mask_account_number(None), "")

    def test_csv_masking_rewrites_only_the_number(self):
        text = owner_csv()
        masked = mask_csv_account_numbers(text)
        self.assertNotIn("62913756", masked)
        original = text.split("\n")
        after = masked.split("\n")
        self.assertEqual(after[0], original[0])
        for index in range(1, len(original)):
            self.assertEqual(after[index], original[index].replace("62913756", "3756", 1))

    def test_masking_is_idempotent_and_keeps_quoting(self):
        text = "\r\n".join(
            [
                '"Account Number","Transaction Description","Transaction Date",'
                '"Transaction Type","Transaction Amount","Balance"',
                '"62913756","ACME, CORP","2026-01-01","Credit","2875.44","6287.99"',
                "",
            ]
        )
        once = mask_csv_account_numbers(text)
        self.assertIn('"3756"', once)
        self.assertIn('"ACME, CORP"', once)
        self.assertIn("\r\n", once)
        self.assertEqual(mask_csv_account_numbers(once), once)

    def test_account_number_above_the_header(self):
        text = "\n".join(
            ["Account Number: 62913756", OWNER_HEADER, ",".join(OWNER_ROWS[0]), ""]
        )
        masked = mask_csv_account_numbers(text)
        self.assertNotIn("62913756", masked)
        self.assertTrue(masked.startswith("Account Number: 3756"))

    def test_nothing_imported_holds_the_full_number(self):
        result = import_one("Checking.csv", owner_csv())
        for row in result.transactions:
            self.assertEqual(row.card_last4, "3756")
        self.assertNotIn("62913756", repr(result))


class ImportTests(unittest.TestCase):
    def test_owner_export_imports_as_a_bank_account(self):
        result = import_one("Checking.csv", owner_csv())
        report = result.reports[0]
        self.assertEqual(report.status, "recognized")
        self.assertEqual(report.account_kind, BANK)
        self.assertEqual(report.account_last4, "3756")
        self.assertEqual(report.accounts, ["Checking ••3756"])
        self.assertEqual(len(result.transactions), len(OWNER_ROWS))
        for row in result.transactions:
            self.assertEqual(row.account_kind, BANK)
            self.assertIn(row.direction, {OUT, IN})
            self.assertRegex(row.balance, r"^-?\d+\.\d{2}$")

    def test_tab_separated_reads_the_same(self):
        commas = import_one("Checking.csv", owner_csv()).transactions
        tabs = import_one("Checking.csv", owner_csv(delimiter="\t")).transactions
        self.assertEqual(tabs, commas)

    def test_bank_name_includes_the_digits(self):
        self.assertEqual(bank_account_name("Checking", "3756"), "Checking ••3756")
        self.assertEqual(bank_account_name("Checking", ""), "Checking")
        self.assertEqual(bank_account_name("", "3756"), "Bank account ••3756")
        self.assertEqual(bank_account_name("Checking ••3756", "3756"), "Checking ••3756")

    def test_a_bank_file_saved_twice_dedupes(self):
        text = owner_csv()
        result = import_statement_files(
            [("Checking.csv", text.encode()), ("Checking (1).csv", text.encode())]
        )
        self.assertEqual(len(result.transactions), len(OWNER_ROWS))
        self.assertEqual(result.stats["duplicates_removed"], len(OWNER_ROWS))

    def test_the_bundled_bank_sample(self):
        result = import_statement_files(
            [("2026 Checking.csv", (SAMPLE / "2026 Checking.csv").read_bytes())]
        )
        report = result.reports[0]
        self.assertEqual(report.account_kind, BANK)
        self.assertEqual(report.accounts, ["Checking ••3756"])
        descriptions = {row.description for row in result.transactions}
        for expected in (
            "CAPITAL ONE CARD PAYMENT",
            "DISCOVER PAYMENT",
            "AMEX EPAYMENT",
            "ACME CORP DIRECT DEP",
            "CASH APP*PARK AVENUE APTS RENT",
            "VENMO PAYMENT FROM J KIM",
            "TRANSFER TO SAVINGS",
        ):
            self.assertIn(expected, descriptions)
        self.assertTrue(any(text.startswith("VENMO") for text in descriptions))


class ExclusionTests(unittest.TestCase):
    def test_bank_spending_counts_and_income_does_not(self):
        rows = import_one("Checking.csv", owner_csv()).transactions
        dicts = [
            {
                "card": row.card,
                "amount": row.amount,
                "transaction_date": row.transaction_date,
                "description": row.description,
                "category": row.category,
                "source_file": row.source_file,
                "account_kind": row.account_kind,
                "direction": row.direction,
            }
            for row in rows
        ]
        flows = build_flow_model(dicts)
        loaded = load_transactions(rows=dicts, use_merchant_rules=False, flows=flows)
        descriptions = {row["description"] for row in loaded}
        # Rent and the everyday outflows count; payroll and interest do not.
        self.assertIn("VENMO PAYMENT TO R ELLISON", descriptions)
        self.assertIn("KROGER #118", descriptions)
        self.assertNotIn("ACME CORP DIRECT DEP", descriptions)
        self.assertNotIn("INTEREST PAYMENT", descriptions)
        self.assertTrue(all(float(row["amount"]) > 0 for row in loaded))
        # spending_rows still drops every bank row for callers that want cards.
        self.assertEqual(spending_rows(dicts), [])

    def test_is_bank_row(self):
        self.assertTrue(is_bank_row({"account_kind": "bank"}))
        self.assertFalse(is_bank_row({"account_kind": ""}))
        self.assertFalse(is_bank_row({}))
        self.assertTrue(
            is_bank_row(Transaction("Checking", "3756", "2026-01-01", "", "X", "1.00", "", "", account_kind="bank"))
        )


if __name__ == "__main__":
    unittest.main()
