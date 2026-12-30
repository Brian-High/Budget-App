"""Cross-file de-duplication checks for statement imports."""

from __future__ import annotations

import unittest

from combine_statements import Transaction
from import_mapping import import_statement_files
from statement_dedupe import StatementFile, dedupe_statement_files, group_statement_files

HEADER = "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit"

MARCH = [
    ("2026-03-02", "TRADER JOE'S #512", "56.90"),
    ("2026-03-05", "NETFLIX.COM", "18.94"),
    ("2026-03-11", "SHELL OIL 57443", "48.12"),
    ("2026-03-28", "DRAGON SUSHI", "40.94"),
    ("2026-03-31", "APPLE.COM/BILL", "20.17"),
    ("2026-03-31", "USPS PO 3401450106", "16.24"),
]


def capital_one_csv(rows, last4="4412"):
    lines = [HEADER]
    for date, description, amount in rows:
        lines.append(f"{date},{date},{last4},{description},Merchandise,{amount},")
    lines.append("")
    return "\n".join(lines)


class ImportDedupeTests(unittest.TestCase):
    def test_capital_one_and_quicksilver_copies_count_once(self):
        text = capital_one_csv(MARCH)
        result = import_statement_files(
            [
                ("Quicksilver.csv", text.encode("utf-8")),
                ("2026-03-31_transaction_download.csv", text.encode("utf-8")),
            ]
        )
        self.assertEqual(result.stats["final"], len(MARCH))
        self.assertEqual(result.stats["duplicates_removed"], len(MARCH))
        self.assertEqual({tx.card for tx in result.transactions}, {"Quicksilver"})
        generic = next(r for r in result.reports if r.name.endswith("download.csv"))
        self.assertEqual(generic.duplicate_rows, len(MARCH))
        self.assertEqual(generic.duplicate_of, "Quicksilver.csv")
        self.assertTrue(generic.redundant)

    def test_same_file_repeats_are_kept(self):
        rows = [("2026-03-04", "COFFEE SHOP", "5.00")] * 3
        result = import_statement_files([("Quicksilver.csv", capital_one_csv(rows).encode("utf-8"))])
        self.assertEqual(result.stats["final"], 3)

    def test_full_year_and_monthly_overlap(self):
        year = []
        for month in range(1, 13):
            for day in (2, 7, 12):
                year.append((f"2026-{month:02d}-{day:02d}", f"MERCHANT {month}-{day}", f"{10 + month + day}.25"))
        march = [row for row in year if row[0].startswith("2026-03")]
        result = import_statement_files(
            [
                ("Quicksilver 2026.csv", capital_one_csv(year).encode("utf-8")),
                ("Quicksilver 2026-03.csv", capital_one_csv(march).encode("utf-8")),
            ]
        )
        self.assertEqual(result.stats["final"], len(year))
        monthly = next(r for r in result.reports if r.name == "Quicksilver 2026-03.csv")
        self.assertTrue(monthly.redundant)

    def test_different_card_numbers_never_merge(self):
        result = import_statement_files(
            [
                ("Quicksilver.csv", capital_one_csv(MARCH, last4="4412").encode("utf-8")),
                ("Journey.csv", capital_one_csv(MARCH, last4="8890").encode("utf-8")),
            ]
        )
        self.assertEqual(result.stats["final"], len(MARCH) * 2)
        self.assertEqual(result.stats["duplicates_removed"], 0)
        self.assertEqual({tx.card for tx in result.transactions}, {"Journey", "Quicksilver"})

    def test_identical_charge_on_two_cards_stays_two(self):
        # Both cards were used at the same shop on the same day for the same
        # amount; nothing but the card differs, and they must not cancel out.
        result = import_statement_files(
            [
                (
                    "Quicksilver.csv",
                    capital_one_csv(
                        [("2026-03-04", "COFFEE SHOP", "5.00")], last4="4412"
                    ).encode("utf-8"),
                ),
                (
                    "Journey.csv",
                    capital_one_csv(
                        [("2026-03-04", "COFFEE SHOP", "5.00")], last4="8890"
                    ).encode("utf-8"),
                ),
            ]
        )
        self.assertEqual(result.stats["final"], 2)
        self.assertEqual(result.stats["duplicates_removed"], 0)
        self.assertEqual(
            sorted(tx.card_last4 for tx in result.transactions), ["4412", "8890"]
        )

    def test_one_statement_twice_dedupes_without_any_card_column(self):
        header = "Date,Description,Amount,Category"
        body = [
            f"2026-03-0{day},{description},{amount},Dining"
            for day, description, amount in MARCH
        ]
        text = "\n".join([header, *body, ""]).encode("utf-8")
        result = import_statement_files(
            [("statement.csv", text), ("statement (1).csv", text)]
        )
        self.assertEqual(result.stats["final"], len(MARCH))
        self.assertEqual(result.stats["duplicates_removed"], len(MARCH))


class DedupeRuleTests(unittest.TestCase):
    def test_coincidental_charge_does_not_merge_two_cards(self):
        def rows(card, descriptions):
            return [
                Transaction(
                    card=card,
                    card_last4="",
                    transaction_date=date,
                    posted_date="",
                    description=description,
                    amount=amount,
                    category="",
                    source_file=f"{card}.csv",
                )
                for date, description, amount in descriptions
            ]

        discover = rows(
            "Discover",
            [("2026-03-04", "SPOTIFY USA", "13.54"), ("2026-03-05", "AMAZON MKTPL", "29.99")],
        )
        amex = rows(
            "Amex",
            [("2026-03-04", "SPOTIFY USA", "13.54"), ("2026-03-09", "SMITHS FOOD", "74.10")],
        )
        result = dedupe_statement_files(
            [
                StatementFile(name="Discover.csv", rows=discover, label="Discover"),
                StatementFile(name="Amex.csv", rows=amex, label="Amex"),
            ]
        )
        self.assertEqual(len(result.transactions), 4)
        self.assertTrue(all(info.skipped == 0 for info in result.files))

    def test_rows_without_card_numbers_group_on_overlap(self):
        def rows(card):
            return [
                Transaction(
                    card=card,
                    card_last4="",
                    transaction_date=date,
                    posted_date="",
                    description=description,
                    amount=amount,
                    category="",
                    source_file=f"{card}.csv",
                )
                for date, description, amount in MARCH
            ]

        files = [
            StatementFile(name="a.csv", rows=rows("Capital One"), label="Capital One"),
            StatementFile(name="b.csv", rows=rows("Quicksilver"), label="Quicksilver"),
        ]
        self.assertEqual(len(group_statement_files(files)), 1)
        result = dedupe_statement_files(files)
        self.assertEqual(len(result.transactions), len(MARCH))
        self.assertEqual({tx.card for tx in result.transactions}, {"Quicksilver"})


if __name__ == "__main__":
    unittest.main()
