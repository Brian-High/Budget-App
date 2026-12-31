/** Month selection, summary totals and Category/Merchant breakdown model. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { isDescending } from "../js/bar_order.js";
import { buildFlowModel } from "../js/flow.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  aggregate,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "../js/plot_categories.js";
import {
  BAR_HEADROOM,
  buildSpendAnalyzerModel,
  isPaymentRow,
  monthName,
  rowsForBreakdownRow,
  rowsForMonth,
} from "../js/spend_analyzer.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function sampleRows() {
  return importStatementFiles(
    SAMPLE_FILES.map((name) => [name, readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8")]),
  ).transactions;
}

function categoryRows() {
  const rows = sampleRows();
  return dropEdgeCats(
    loadTransactions({
      rows,
      normalize: true,
      // The flow decides what is spending, so a card payment stays out.
      flows: buildFlowModel({ rows }),
      useMerchantRules: true,
      dropVenmoPaybacks: false,
    }),
  );
}

function sum(rows) {
  return rows.reduce((total, row) => total + Number(row.amount), 0);
}

test("the newest month is selected by default", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows });
  const months = rows.map((row) => row.month).sort();
  assert.equal(model.selected, months[months.length - 1]);
  assert.equal(model.selected, "2026-12");
  assert.equal(model.monthName, "December 2026");
});

test("every month of the selected year gets a bar, in calendar order", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows });
  assert.deepEqual(
    model.months.map((bar) => bar.month),
    [
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ],
  );
  assert.equal(model.months.filter((bar) => bar.selected).length, 1);
  assert.ok(model.months.every((bar) => bar.heightPct >= 0 && bar.heightPct <= 100));
});

test("bar heights are proportional to the month totals", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows });
  const peak = Math.max(...model.months.map((bar) => bar.total));
  const scale = peak / BAR_HEADROOM;
  for (const bar of model.months) {
    if (bar.total === 0) continue;
    assert.ok(Math.abs(bar.heightPct - Math.max(2, (bar.total / scale) * 100)) < 1e-9, bar.month);
  }
});

test("selecting a month changes the summary and the breakdown", () => {
  const rows = categoryRows();
  const december = buildSpendAnalyzerModel({ rows });
  const july = buildSpendAnalyzerModel({ rows, month: "2026-07" });
  assert.equal(july.selected, "2026-07");
  assert.equal(july.monthName, "July 2026");
  assert.notEqual(july.monthTotal, december.monthTotal);
  assert.equal(july.monthCount, rowsForMonth(rows, "2026-07").length);
});

test("the selected-month total and count match the spending behind them", () => {
  const rows = categoryRows();
  for (const month of ["2026-01", "2026-06", "2026-12"]) {
    const model = buildSpendAnalyzerModel({ rows, month });
    const scoped = rowsForMonth(rows, month);
    assert.equal(model.monthCount, scoped.length, month);
    // Card payments are not spending, so they are out of the total until the
    // visitor answers the prompt with "leave as they are".
    const spending = scoped.filter((row) => !isPaymentRow(row));
    assert.ok(Math.abs(model.monthTotal - sum(spending)) < 1e-6, month);
    assert.equal(model.months.find((bar) => bar.selected).count, scoped.length, month);
  }
});

test("category breakdown rows add up to the month total", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-12" });
  const total = model.breakdown.reduce((acc, row) => acc + row.amount, 0);
  assert.ok(Math.abs(total - model.monthTotal) < 1e-6);
  // Payments are out of both, so the counts agree on spending only.
  const spendingCount = rowsForMonth(rows, "2026-12").filter((row) => !isPaymentRow(row)).length;
  const counts = model.breakdown.reduce((acc, row) => acc + row.count, 0);
  assert.equal(counts, spendingCount);
});

test("percentages are shares of the month and roughly add up to 100", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-12", });
  const pct = model.breakdown.reduce((acc, row) => acc + row.pct, 0);
  assert.ok(Math.abs(pct - 100) < 1e-6, `percentages sum to ${pct}`);
  assert.equal(model.breakdown[0].pctLabel, `${Math.round(model.breakdown[0].pct)}%`);
});

test("breakdown rows are largest-first in both tabs", () => {
  const rows = categoryRows();
  for (const tab of ["category", "merchant"]) {
    for (const month of ["2026-03", "2026-12"]) {
      const model = buildSpendAnalyzerModel({ rows, month, tab, });
      assert.ok(isDescending(model.breakdown), `${tab} ${month}`);
    }
  }
});

test("a merchant row expands to exactly its own transactions", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-12", tab: "merchant", });
  for (const row of model.breakdown.slice(0, 5)) {
    const tx = rowsForBreakdownRow(rows, model.selected, "merchant", row.name);
    assert.equal(tx.length, row.count, row.name);
    assert.ok(Math.abs(sum(tx) - row.amount) < 1e-6, row.name);
    assert.ok(tx.every((entry) => entry.description.trim() === row.name));
  }
});

test("a category row expands to exactly its own transactions", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-12", tab: "category", });
  for (const row of model.breakdown.slice(0, 5)) {
    const tx = rowsForBreakdownRow(rows, model.selected, "category", row.name);
    assert.equal(tx.length, row.count, row.name);
    assert.ok(Math.abs(sum(tx) - row.amount) < 1e-6, row.name);
  }
});

test("the breakdown lists every row, with nothing hidden behind Show all", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-12", tab: "merchant" });
  // A merchant month has more rows than the old cap of six, and all are shown:
  // a row that is cut is a merchant the visitor cannot reach.
  assert.ok(model.breakdown.length > 6);
  assert.equal(model.visible, undefined, "no paging in the model");
  assert.equal(model.hiddenCount, undefined);
});

test("switching to the merchant tab keeps the month and re-groups", () => {
  const rows = categoryRows();
  const byCategory = buildSpendAnalyzerModel({ rows, month: "2026-11", tab: "category" });
  const byMerchant = buildSpendAnalyzerModel({ rows, month: "2026-11", tab: "merchant" });
  assert.equal(byMerchant.selected, byCategory.selected);
  assert.equal(byMerchant.monthTotal, byCategory.monthTotal);
  assert.equal(byMerchant.monthCount, byCategory.monthCount);
  assert.notDeepEqual(
    byMerchant.breakdown.map((row) => row.name),
    byCategory.breakdown.map((row) => row.name),
  );
});

test("an unknown tab falls back to category", () => {
  const model = buildSpendAnalyzerModel({ rows: categoryRows(), tab: "nonsense" });
  assert.equal(model.tab, "category");
});

test("a month outside the data is ignored in favour of the newest month", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2019-04" });
  assert.equal(model.selected, "2026-12");
});

test("a multi-year dataset offers a year choice and scopes bars to one year", () => {
  const rows = [
    { transaction_date: "2025-11-02", amount: 40, category: "Groceries", description: "SHOP", month: "2025-11" },
    { transaction_date: "2026-01-03", amount: 60, category: "Gas", description: "FUEL", month: "2026-01" },
    { transaction_date: "2026-02-04", amount: 20, category: "Gas", description: "FUEL", month: "2026-02" },
  ];
  const model = buildSpendAnalyzerModel({ rows });
  assert.equal(model.year, 2026);
  assert.equal(model.hasYearChoice, true);
  assert.deepEqual(model.months.map((bar) => bar.month), ["2026-01", "2026-02"]);
  const older = buildSpendAnalyzerModel({ rows, year: 2025 });
  assert.equal(older.year, 2025);
  assert.deepEqual(older.months.map((bar) => bar.month), ["2025-11"]);
  assert.equal(older.selected, "2025-11");
  assert.equal(older.monthTotal, 40);
});

test("a single-year dataset has no year switcher", () => {
  const model = buildSpendAnalyzerModel({ rows: categoryRows() });
  assert.equal(model.hasYearChoice, false);
});

test("month names are spelled out for the summary line", () => {
  assert.equal(monthName("2026-01"), "January 2026");
  assert.equal(monthName("2026-12"), "December 2026");
});

test("the analyzer aggregates the same dollars as the category chart", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, });
  const [categories, totals, months, monthly] = aggregate(rows, { always: CORE_CATEGORIES });
  assert.ok(months.length > 0);
  const grand = Object.values(totals).reduce((acc, value) => acc + value, 0);
  const analyzerGrand = model.months.reduce((acc, bar) => acc + bar.total, 0);
  assert.ok(Math.abs(analyzerGrand - grand) < 1e-6);
  assert.ok(categories.length > 0 && monthly);
});
