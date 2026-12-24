"""Chart layout checks: amounts on the left, category names in the plot."""

from __future__ import annotations

import unittest
from pathlib import Path

from chart_layout import (
    compact_money,
    horizontal_bar_range,
    money_label,
    place_category_label,
)
from import_mapping import import_statement_files
from plot_categories import (
    CORE_CATEGORIES,
    aggregate,
    drop_edge_partial_months,
    load_transactions,
    plot_categories,
)
from plot_spending import drop_edge_partial_months as drop_card_months
from plot_spending import load_monthly_by_card, plot_monthly
from plotly_categories import plot_categories_plotly, plot_category_averages_plotly
from plotly_spending import plot_monthly_plotly

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "web" / "sample"


def _sample_rows():
    files = [(path.name, path.read_bytes()) for path in sorted(SAMPLE.glob("*.csv"))]
    result = import_statement_files(files)
    return [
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
        for tx in result.transactions
    ]


class LayoutHelperTests(unittest.TestCase):
    def test_money_and_compact_labels(self):
        self.assertEqual(money_label(14933.91), "$14,934")
        self.assertEqual(money_label(1244.49, suffix="/mo"), "$1,244/mo")
        self.assertEqual(compact_money(3000), "$3k")
        self.assertEqual(compact_money(1500), "$1.5k")

    def test_short_bar_label_sits_outside(self):
        spec = place_category_label("Other", 200, 10000, 640)
        self.assertEqual(spec["xanchor"], "left")
        self.assertEqual(spec["text"], "Other")
        self.assertGreater(spec["xshift"], 0)

    def test_long_bar_label_sits_inside(self):
        spec = place_category_label("Groceries", 9700, 10000, 640)
        self.assertEqual(spec["xanchor"], "right")
        self.assertEqual(spec["text"], "Groceries")
        self.assertLess(spec["xshift"], 0)

    def test_horizontal_range_leaves_little_unused_space(self):
        low, high = horizontal_bar_range(14934)
        self.assertEqual(low, 0)
        self.assertLess(high, 14934 * 1.08)
        self.assertGreater(high, 14934)


class PlotlyChartLayoutTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rows = _sample_rows()
        loaded = drop_edge_partial_months(
            load_transactions(
                rows=rows,
                normalize=True,
                use_merchant_rules=True,
                drop_venmo_paybacks=False,
            )
        )
        cls.categories, cls.totals, cls.months, cls.monthly = aggregate(
            loaded, always=CORE_CATEGORIES
        )
        months, card_names, data = load_monthly_by_card(
            rows=rows, drop_venmo_paybacks=False
        )
        cls.card_months, cls.card_data = drop_card_months(months, data, rows=rows)
        cls.card_names = card_names

    def _assert_horizontal_panel(self, fig, *, suffix=""):
        bar = fig.data[0]
        self.assertEqual(bar.orientation, "h")
        self.assertFalse(bar.text)
        ticktext = list(fig.layout.yaxis.ticktext or [])
        self.assertTrue(ticktext)
        self.assertTrue(all(label.startswith("$") for label in ticktext))
        if suffix:
            self.assertTrue(all(label.endswith(suffix) for label in ticktext))
        self.assertEqual(list(fig.layout.yaxis.tickvals), list(bar.y))
        labels = [
            annotation
            for annotation in fig.layout.annotations
            if getattr(annotation, "name", None) == "category-label"
        ]
        self.assertEqual({annotation.text for annotation in labels}, set(bar.y))
        self.assertLessEqual(fig.layout.margin.l, 80)
        self.assertLessEqual(fig.layout.margin.r, 20)
        self.assertLess(fig.layout.xaxis.range[1], max(bar.x) * 1.08)

    def test_category_totals_chart_layout(self):
        fig = plot_categories_plotly(
            self.categories, self.totals, self.months, self.monthly
        )
        self._assert_horizontal_panel(fig)
        self.assertTrue(fig.layout.yaxis2.automargin)
        self.assertLessEqual(fig.layout.margin.l, 80)

    def test_category_averages_chart_layout(self):
        fig = plot_category_averages_plotly(
            self.categories, self.totals, self.months, self.monthly
        )
        self._assert_horizontal_panel(fig, suffix="/mo")

    def test_monthly_card_chart_uses_tight_margins(self):
        fig = plot_monthly_plotly(self.card_months, self.card_names, self.card_data)
        self.assertLessEqual(fig.layout.margin.l, 56)
        self.assertLessEqual(fig.layout.margin.r, 16)
        self.assertTrue(fig.layout.yaxis.automargin)


class MatplotlibChartLayoutTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rows = _sample_rows()
        loaded = drop_edge_partial_months(
            load_transactions(
                rows=rows,
                normalize=True,
                use_merchant_rules=True,
                drop_venmo_paybacks=False,
            )
        )
        cls.categories, cls.totals, cls.months, cls.monthly = aggregate(
            loaded, always=CORE_CATEGORIES
        )
        months, card_names, data = load_monthly_by_card(
            rows=rows, drop_venmo_paybacks=False
        )
        cls.card_months, cls.card_data = drop_card_months(months, data, rows=rows)
        cls.card_names = card_names

    def test_horizontal_bars_use_amount_ticks_and_category_names(self):
        fig = plot_categories(
            self.categories,
            self.totals,
            self.months,
            self.monthly,
            show=False,
            close=False,
        )
        ax = fig.axes[0]
        tick_labels = [label.get_text() for label in ax.get_yticklabels()]
        self.assertTrue(tick_labels)
        self.assertTrue(all(text.startswith("$") for text in tick_labels))
        annotation_text = {child.get_text() for child in ax.texts}
        self.assertIn("Groceries", annotation_text)
        self.assertTrue(any(text in annotation_text for text in ("Other", "Entertainment")))
        left, right = ax.get_xlim()
        self.assertEqual(left, 0)
        self.assertLess(right, max(self.totals.values()) * 1.08)
        fig.clf()

    def test_monthly_card_chart_builds(self):
        fig = plot_monthly(
            self.card_months,
            self.card_names,
            self.card_data,
            show=False,
            close=False,
        )
        self.assertTrue(fig.axes)
        fig.clf()


if __name__ == "__main__":
    unittest.main()
