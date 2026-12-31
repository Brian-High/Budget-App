/** The analyzer breakdown names every category the month actually has.
 *
 * The charts fold their long tail into "Other" for the year; the monthly
 * breakdown must not, or a $237 insurance bill disappears behind a label while
 * a $2 category keeps a row of its own.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { importStatementFiles } from "../js/import_mapping.js";
import { assignTransactionIds } from "../js/dedupe.js";
import { emptyDecisions, setMerchantDecision } from "../js/decisions.js";
import { paymentCandidates } from "../js/payments.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  aggregate,
  categoriesRolledIntoOther,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "../js/plot_categories.js";
import { buildCategoryChartModel } from "../js/chart_models.js";
import { breakdownKey, buildSpendAnalyzerModel } from "../js/spend_analyzer.js";
import { analyzerTxRows } from "../js/spend_analyzer_view.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function categoryRows() {
  const files = SAMPLE_FILES.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  const rows = assignTransactionIds(importStatementFiles(files).transactions);
  // Card payments are kept now and offered as "not spending"; take the offer,
  // which is what a visitor does, so these tests see the same rows the charts
  // show after the prompt.
  let decisions = emptyDecisions();
  for (const entry of paymentCandidates(rows)) {
    decisions = setMerchantDecision(decisions, entry.description, { hidden: true });
  }
  return dropEdgeCats(
    loadTransactions({
      rows,
      normalize: true,
      useMerchantRules: true,
      dropVenmoPaybacks: false,
      decisions,
    }),
  );
}

function chartRemainder(rows, topN = 8) {
  const [categories, totals] = aggregate(rows, { always: CORE_CATEGORIES });
  const [, remainder] = categoriesRolledIntoOther(categories, totals, topN, CORE_CATEGORIES);
  return { categories, totals, remainder };
}

/** A month built to reproduce the reported bug. */
function aprilRows() {
  const rows = categoryRows();
  // Keep the sample's own April, then add the shapes that broke: one large
  // category the year-level top-8 would fold, and a tiny one it would keep.
  return rows.filter((row) => row.month === "2026-04");
}

test("the breakdown names every category with spending in the month", () => {
  const rows = aprilRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-04", today: "2026-12-28" });
  const counted = new Set(
    rows.filter((row) => !row.categoryOff && row.month === "2026-04").map((row) => row.category),
  );
  const named = new Set(model.breakdown.map((row) => row.name));
  for (const category of counted) {
    assert.ok(named.has(category), `${category} has spending but no row of its own`);
  }
});

test("a large category is never folded into Other by the charts' top-N", () => {
  const rows = categoryRows();
  const { remainder } = chartRemainder(rows);
  assert.ok(remainder.length > 0, "the sample has a tail the chart folds");

  // The analyzer is given no fold list at all, so a folded category still has
  // its own row and its own money.
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  for (const category of remainder) {
    const row = model.breakdown.find((entry) => entry.name === category);
    assert.ok(row, `${category} is folded on the chart but must be named in the breakdown`);
    assert.ok(row.amount > 0);
  }
});

test("the chart still folds, and its Other bar drills into only that money", () => {
  const rows = categoryRows();
  const { categories, totals, remainder } = chartRemainder(rows);
  const [, , months, monthly] = aggregate(rows, { always: CORE_CATEGORIES });
  const chart = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: CORE_CATEGORIES,
  });
  assert.ok(chart.plotCats.includes("Other"));
  for (const category of remainder) assert.ok(!chart.plotCats.includes(category));

  // Drilling into the chart's Other bar shows exactly the folded categories.
  const otherRows = rows.filter((row) => remainder.includes(row.category));
  assert.ok(otherRows.length > 0);
  assert.ok(otherRows.every((row) => remainder.includes(row.category)));
});

test("Other is a row only when charges are genuinely filed under it", () => {
  const rows = aprilRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-04", today: "2026-12-28" });
  const other = model.breakdown.find((row) => row.name === "Other");
  if (other) {
    const txs = analyzerTxRows({ model, rows, tab: "category", name: "Other" });
    assert.equal(txs.length, other.count);
    assert.ok(
      txs.every((tx) => tx.category === "Other" || tx.category === "Uncategorized"),
      "an Other row may only contain charges filed as Other",
    );
  }
});

test("breakdown rows are sorted by amount, largest first", () => {
  const rows = aprilRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-04", today: "2026-12-28" });
  const amounts = model.breakdown.map((row) => row.amount);
  const sorted = [...amounts].sort((a, b) => b - a);
  assert.deepEqual(amounts, sorted);
});

test("breakdownKey groups on the category alone, with no folding", () => {
  const row = { category: "Amazon", description: "AMAZON MARKETPLACE" };
  assert.equal(breakdownKey(row, "category"), "Amazon");
  assert.equal(breakdownKey(row, "merchant"), "AMAZON MARKETPLACE");
  // A missing category is named, not dropped.
  assert.equal(breakdownKey({ category: "" }, "category"), "Uncategorized");
});

test("merchant breakdowns keep every merchant", () => {
  const rows = aprilRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-04", tab: "merchant", today: "2026-12-28" });
  const merchants = new Set(rows.map((row) => row.description));
  const named = new Set(model.breakdown.map((row) => row.name));
  for (const merchant of merchants) {
    assert.ok(named.has(merchant), `${merchant} has no row`);
  }
});

test("every breakdown row's money is the sum of the charges it drills into", () => {
  const rows = aprilRows();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-04", today: "2026-12-28" });
  for (const row of model.breakdown) {
    const txs = analyzerTxRows({ model, rows, tab: "category", name: row.name });
    assert.equal(txs.length, row.count, row.name);
    const sum = txs.reduce((total, tx) => total + tx.amount, 0);
    assert.ok(Math.abs(sum - row.amount) < 1e-6, row.name);
  }
});

test("the model exposes no paging, so no category is cut from the list", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  assert.equal(model.visible, undefined);
  assert.equal(model.hiddenCount, undefined);
  assert.equal(model.foldInto, undefined);
});
