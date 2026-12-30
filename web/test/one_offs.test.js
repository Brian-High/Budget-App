/** One-offs: real spending, kept out of the typical month. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildAveragesChartModel, buildCategoryChartModel } from "../js/chart_models.js";
import { assignTransactionIds } from "../js/dedupe.js";
import { emptyDecisions, setTransactionDecision } from "../js/decisions.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { CATEGORY_COLORS, categoryColor } from "../js/palette.js";
import {
  ALWAYS_PRESENT_CATEGORIES,
  CORE_CATEGORIES,
  ONE_OFFS,
  aggregate,
  isOneOffs,
  loadTransactions,
} from "../js/plot_categories.js";
import { buildSpendAnalyzerModel, monthTotals } from "../js/spend_analyzer.js";
import { averageFootnoteText } from "../js/spend_analyzer_view.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const ALWAYS = [...CORE_CATEGORIES, ONE_OFFS];

function parse(rows) {
  const text = [
    "Date,Description,Amount,Category",
    ...rows.map((row) => `${row.date},${row.description},${row.amount},${row.category || "Other"}`),
    "",
  ].join("\n");
  return assignTransactionIds(importStatementFiles([["2026 Amex.csv", text]]).transactions);
}

/** Two ordinary months, then a flight in March. */
const MONTHS = [
  { date: "01/10/2026", description: "WHOLEFDS MKT 102", amount: "100.00", category: "Merchandise" },
  { date: "02/10/2026", description: "WHOLEFDS MKT 102", amount: "100.00", category: "Merchandise" },
  { date: "03/10/2026", description: "WHOLEFDS MKT 102", amount: "100.00", category: "Merchandise" },
];

const FLIGHT = { date: "03/20/2026", description: "DELTA AIR LINES", amount: "900.00", category: "One-offs" };

function withFlight() {
  return parse([...MONTHS, FLIGHT]);
}

test("One-offs always exists, even with no charge in it", () => {
  const rows = parse(MONTHS);
  const loaded = loadTransactions({ rows, useMerchantRules: true });
  const [categories, totals] = aggregate(loaded, { always: ALWAYS });
  assert.ok(categories.includes(ONE_OFFS), "One-offs is a series with nothing in it");
  assert.equal(totals[ONE_OFFS], 0);
  assert.deepEqual(ALWAYS_PRESENT_CATEGORIES, [ONE_OFFS]);
  assert.equal(isOneOffs("One-offs"), true);
  assert.equal(isOneOffs("one-offs"), false);
});

test("a one-off counts in the month total and the category breakdown", () => {
  const rows = withFlight();
  const model = buildSpendAnalyzerModel({ rows, month: "2026-03", today: "2026-04-02" });
  const march = model.months.find((bar) => bar.month === "2026-03");
  // 100 of groceries plus the 900 flight.
  assert.equal(march.total, 1000);
  assert.equal(march.oneOffs, 900);
  assert.equal(march.typical, 100);

  const row = model.breakdown.find((entry) => entry.name === ONE_OFFS);
  assert.ok(row, "One-offs is its own line in the breakdown");
  assert.equal(row.amount, 900);
  assert.equal(model.monthTotal, 1000);
});

test("a one-off does not reach the analyzer's average line", () => {
  const rows = withFlight();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-04-02" });
  // January and February are 100 each; March is 1000 in total but 100 typical.
  assert.equal(model.average.average, 100);
  assert.equal(model.hasOneOffs, true);
  assert.equal(model.oneOffsTotal, 900);
});

test("without a one-off the average is the plain average", () => {
  const rows = parse(MONTHS);
  const model = buildSpendAnalyzerModel({ rows, today: "2026-04-02" });
  assert.equal(model.average.average, 100);
  assert.equal(model.hasOneOffs, false);
});

test("one-offs stay out of the Averages tab", () => {
  const rows = withFlight();
  const loaded = loadTransactions({ rows, useMerchantRules: true });
  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  const model = buildAveragesChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
    today: "2026-04-02",
  });
  // 300 of groceries over 3 months, with the 900 flight not divided in.
  assert.equal(model.grandAvg, 100);
  assert.equal(model.oneOffsTotal, 900);
  assert.equal(model.hasOneOffs, true);
  const groceries = model.bars.find((bar) => bar.category === "Groceries");
  assert.equal(groceries.amount, 100);
});

test("the Averages tab shows One-offs as a total, not as a monthly average", () => {
  const rows = withFlight();
  const loaded = loadTransactions({ rows, useMerchantRules: true });
  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  const model = buildAveragesChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
    today: "2026-04-02",
  });
  const bar = model.bars.find((entry) => entry.category === ONE_OFFS);
  assert.ok(bar, "One-offs keeps a row of its own");
  // It is the period total, labelled as such, not $0/mo and not an average.
  assert.equal(bar.amount, 900);
  assert.equal(bar.periodTotal, 900);
  assert.equal(bar.label, "One-offs (total)");
  assert.equal(bar.suffix, "");
  // No other bar is relabelled.
  const groceries = model.bars.find((entry) => entry.category === "Groceries");
  assert.equal(groceries.label, undefined);
  assert.equal(groceries.suffix, undefined);
});

test("One-offs keeps its own colour and series in the charts", () => {  const rows = withFlight();
  const loaded = loadTransactions({ rows, useMerchantRules: true });
  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  const model = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
  });
  assert.ok(model.plotCats.includes(ONE_OFFS));
  assert.equal(model.colors[ONE_OFFS], CATEGORY_COLORS[ONE_OFFS]);
  assert.equal(categoryColor(ONE_OFFS), CATEGORY_COLORS[ONE_OFFS]);
  // The bar for March is the full 1000: the one-off is in the month.
  const marchIndex = model.months.indexOf("2026-03");
  const marchTotal = model.series.reduce((sum, item) => sum + item.values[marchIndex], 0);
  assert.equal(marchTotal, 1000);
});

test("the caption appears only when a one-off exists", () => {
  const withOne = buildSpendAnalyzerModel({ rows: withFlight(), today: "2026-04-02" });
  assert.match(averageFootnoteText(withOne), /One-offs/);
  const without = buildSpendAnalyzerModel({ rows: parse(MONTHS), today: "2026-04-02" });
  assert.equal(averageFootnoteText(without), "");
});

test("One-offs is not the same thing as not spending", () => {
  const rows = withFlight();
  const flight = rows.find((row) => row.description === "DELTA AIR LINES");

  // A one-off stays in the totals.
  const asOneOff = loadTransactions({ rows, useMerchantRules: true });
  assert.ok(asOneOff.some((row) => row.category === ONE_OFFS));
  assert.equal(asOneOff.reduce((sum, row) => sum + row.amount, 0), 1200);

  // Marking it not spending removes it from the totals entirely.
  const decisions = setTransactionDecision(emptyDecisions(), flight, { hidden: true });
  const hidden = loadTransactions({ rows, decisions, useMerchantRules: true });
  assert.equal(hidden.reduce((sum, row) => sum + row.amount, 0), 300);
  assert.equal(hidden.some((row) => row.category === ONE_OFFS), false);
});

test("a merchant-wide one-off decision covers the whole merchant", () => {
  const rows = parse([
    ...MONTHS,
    { date: "03/20/2026", description: "DELTA AIR LINES 0062", amount: "900.00", category: "Travel" },
    { date: "06/14/2026", description: "DELTA AIR LINES 0091", amount: "400.00", category: "Travel" },
  ]);
  const first = rows.find((row) => row.description === "DELTA AIR LINES 0062");
  let decisions = emptyDecisions();
  decisions = setTransactionDecision(decisions, first, { category: ONE_OFFS });
  // The decision is per charge; a second flight is still Travel until the
  // visitor says otherwise, which is what the sheet's merchant line is for.
  const loaded = loadTransactions({ rows, decisions, useMerchantRules: true });
  const flights = loaded.filter((row) => row.description.startsWith("DELTA"));
  assert.equal(flights.length, 2);
  assert.equal(flights.filter((row) => row.category === ONE_OFFS).length, 1);
});

test("month totals keep the full total and the typical figure apart", () => {
  const rows = withFlight();
  const loaded = loadTransactions({ rows, useMerchantRules: true });
  const byMonth = monthTotals(loaded);
  assert.equal(byMonth.get("2026-03").total, 1000);
  assert.equal(byMonth.get("2026-03").typical, 100);
  assert.equal(byMonth.get("2026-03").oneOffs, 900);
  // A month with no one-off reports zero for it, not undefined.
  assert.equal(byMonth.get("2026-01").oneOffs, 0);
});

test("a credit filed as a one-off still reduces the month", () => {
  const rows = parse([
    ...MONTHS,
    { date: "03/20/2026", description: "DELTA AIR LINES", amount: "900.00", category: "One-offs" },
    { date: "03/28/2026", description: "DELTA REFUND", amount: "-900.00", category: "One-offs" },
  ]);
  const model = buildSpendAnalyzerModel({ rows, month: "2026-03", today: "2026-04-02" });
  const march = model.months.find((bar) => bar.month === "2026-03");
  assert.equal(march.total, 100);
  assert.equal(march.oneOffs, 0);
});
