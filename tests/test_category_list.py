"""A category the visitor invented is a category everywhere.

Mirrors ``web/test/category_list.test.js``. A category made in the sheet
("+ New category…") is real to the visitor the moment they type it, but nothing
in a statement names it — so the app has to carry it itself, in the decisions
record, or it exists only on the charge it was filed on and is gone from the
Filters panel after a reload or a backup round trip.
"""

from __future__ import annotations

import unittest

from decisions import (
    add_category,
    count_decisions,
    empty_decisions,
    export_decisions,
    import_decisions,
    normalize_decisions,
    set_category_rename,
    set_merchant_decision,
    set_transaction_decision,
)


class InventedCategoryTests(unittest.TestCase):
    def test_adding_a_category_keeps_it_and_counts_it(self):
        decisions = add_category(empty_decisions(), "Pets")
        self.assertEqual(decisions["known"], ["Pets"])
        # It is a change worth backing up: nothing in the statements brings it back.
        self.assertEqual(count_decisions(decisions), 1)
        # Adding the same name twice is the same category, not two.
        self.assertEqual(add_category(decisions, "Pets")["known"], ["Pets"])
        self.assertEqual(add_category(decisions, "  ")["known"], ["Pets"])

    def test_a_category_the_visitor_typed_is_trimmed_and_capped(self):
        decisions = add_category(empty_decisions(), "  Pets  ")
        self.assertEqual(decisions["known"], ["Pets"])
        long_name = "x" * 200
        self.assertEqual(len(add_category(empty_decisions(), long_name)["known"][0]), 60)

    def test_an_invented_category_travels_in_the_backup_file(self):
        decisions = add_category(empty_decisions(), "Pets")
        payload = export_decisions(decisions)
        self.assertEqual(payload["decisions"]["known"], ["Pets"])

        back = import_decisions(payload)
        self.assertTrue(back["ok"])
        self.assertEqual(back["decisions"]["known"], ["Pets"])

    def test_a_backup_with_only_an_invented_category_is_a_valid_file(self):
        self.assertTrue(import_decisions({"known": ["Pets"]})["ok"])

    def test_a_rename_shows_the_new_name_and_undoing_it_brings_the_old_one_back(self):
        decisions = add_category(empty_decisions(), "Pets")
        renamed = set_category_rename(decisions, "Pets", "Animals")
        self.assertEqual(renamed["category"], {"Pets": "Animals"})
        # The invented name is what the rename is keyed by, so nothing is lost.
        self.assertEqual(renamed["known"], ["Pets"])
        self.assertEqual(set_category_rename(renamed, "Pets", "")["category"], {})
        self.assertEqual(set_category_rename(renamed, "Pets", "")["known"], ["Pets"])

    def test_a_category_a_rule_mentions_needs_no_entry_of_its_own(self):
        # The rule already carries the name, so the list can be built from the
        # decisions without inventing anything. This is the case a merchant rule
        # covers: the answer is on the rule, not on a charge.
        decisions = set_merchant_decision(empty_decisions(), "SHELL OIL", {"category": "Pets"})
        self.assertEqual(decisions["known"], [])
        self.assertEqual(list(decisions["merchant"].values())[0]["category"], "Pets")

    def test_a_stored_known_list_is_cleaned_on_the_way_in(self):
        decisions, dropped = normalize_decisions({"known": ["Pets", "Pets", "", None, "  Hobby  "]})
        self.assertEqual(dropped, 0)
        self.assertEqual(decisions["known"], ["Pets", "Hobby"], "trimmed, deduped, in order")
        # Anything that is not a list of names is dropped rather than trusted.
        self.assertEqual(normalize_decisions({"known": "Pets"})[0]["known"], [])

    def test_a_charge_filed_under_an_invented_category_keeps_the_answer(self):
        row = {"tx_id": "t1", "description": "CORNER STORE 44", "transaction_date": "2026-03-04", "amount": "12.00"}
        decisions = add_category(empty_decisions(), "Pets")
        decisions = set_transaction_decision(decisions, row, {"category": "Pets"})
        self.assertEqual(decisions["tx"]["t1"]["category"], "Pets")
        self.assertEqual(decisions["known"], ["Pets"], "the name survives the charge being forgotten")

    def test_a_repayment_against_an_invented_category_round_trips(self):
        # "What it pays back" is a category picker like any other, so a category
        # the visitor made has to be choosable there and survive the backup.
        row = {"tx_id": "t1", "description": "VENMO PAYMENT FROM J KIM", "transaction_date": "2026-01-03", "amount": "-925.00"}
        decisions = add_category(empty_decisions(), "Pets")
        decisions = set_transaction_decision(decisions, row, {"flow": "repayment", "repaymentFor": "Pets"})
        self.assertEqual(decisions["tx"]["t1"]["repaymentFor"], "Pets")

        back = import_decisions(export_decisions(decisions))
        self.assertTrue(back["ok"])
        self.assertEqual(back["decisions"]["tx"]["t1"]["repaymentFor"], "Pets")
        self.assertEqual(back["decisions"]["known"], ["Pets"], "the invented name travels with it")


if __name__ == "__main__":
    unittest.main()
