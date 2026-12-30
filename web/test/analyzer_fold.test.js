/** The analyzer and the charts must call the same money the same thing. */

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

test("a category folded into Other on the chart is folded the same way in the analyzer", () => {
  const rows = categoryRows();
  const { categories, totals, remainder } = chartRemainder(rows);
  const chart = buildCategoryChartModel(categories, totals, ...aggregate(rows, { always: CORE_CATEGORIES }).slice(2));
  assert.deepEqual(remainder, ["Amazon"]);
  assert.ok(chart.plotCats.includes("Other"));
  assert.ok(!chart.plotCats.includes("Amazon"));

  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28", foldInto: remainder, all: true });
  const names = model.breakdown.map((row) => row.name);
  assert.ok(names.includes("Other"), "the analyzer shows an Other row");
  assert.ok(!names.includes("Amazon"), "Amazon is not named separately in the analyzer");
  assert.deepEqual(model.foldInto, ["Amazon"]);
});

test("the Other row's money and transactions are Amazon's", () => {
  const rows = categoryRows();
  const { remainder, totals } = chartRemainder(rows);
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28", foldInto: remainder, all: true });
  const other = model.breakdown.find((row) => row.name === "Other");
  assert.ok(other.amount > 0);

  const txs = analyzerTxRows({ model, rows, tab: "category", name: "Other" });
  assert.equal(txs.length, other.count);
  assert.ok(txs.every((tx) => tx.category === "Amazon"));
  const sum = txs.reduce((total, tx) => total + tx.amount, 0);
  assert.ok(Math.abs(sum - other.amount) < 1e-9);
  // And it matches the chart's Other bar for the whole period, minus other months.
  assert.ok(other.amount <= totals.Amazon + 1e-9);
});

test("without a fold list every category keeps its own name", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28", all: true });
  assert.deepEqual(model.foldInto, []);
  assert.ok(model.breakdown.some((row) => row.name === "Amazon"));
});

test("merchant breakdowns are never folded", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({
    rows,
    today: "2026-12-28",
    tab: "merchant",
    foldInto: ["Amazon"],
    all: true,
  });
  assert.deepEqual(model.foldInto, []);
  assert.ok(!model.breakdown.some((row) => row.name === "Other"));
});

test("breakdownKey honours the fold list only for categories", () => {
  const row = { category: "Amazon", description: "AMAZON MARKETPLACE" };
  const fold = new Set(["Amazon"]);
  assert.equal(breakdownKey(row, "category", fold), "Other");
  assert.equal(breakdownKey(row, "category"), "Amazon");
  assert.equal(breakdownKey(row, "merchant", fold), "AMAZON MARKETPLACE");
});
