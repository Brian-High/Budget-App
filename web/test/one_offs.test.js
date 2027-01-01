/** One-offs: a category whose switch starts off, and nothing more than that. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildAveragesChartModel, buildCategoryChartModel } from "../js/chart_models.js";
import {
  allCategoriesOn,
  defaultOffCategories,
  disabledCategories,
  enableCategory,
  excludedLine,
  hasUserDisabled,
  isCategoryOff,
} from "../js/category_toggles.js";
import { assignTransactionIds } from "../js/dedupe.js";
import { emptyDecisions, setTransactionDecision } from "../js/decisions.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { CATEGORY_COLORS, categoryColor } from "../js/palette.js";
import {
  ALWAYS_PRESENT_CATEGORIES,
  CORE_CATEGORIES,
  INVESTING_CATEGORY,
  ONE_OFFS,
  aggregate,
  isOneOffs,
  loadTransactions,
} from "../js/plot_categories.js";
import { buildSpendAnalyzerModel, monthTotals } from "../js/spend_analyzer.js";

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

/** Load with the switches the visitor has set. */
function load(rows, switches) {
  return loadTransactions({
    rows,
    useMerchantRules: true,
    disabled: disabledCategories(switches),
  });
}

test("One-offs exists as a category, and its switch starts off", () => {
  assert.equal(isOneOffs("One-offs"), true);
  assert.equal(isOneOffs("one-offs"), false);
  assert.deepEqual(ALWAYS_PRESENT_CATEGORIES, [ONE_OFFS]);
  // Investing starts off too: it is money saved, not money spent.
  assert.deepEqual(defaultOffCategories(), [ONE_OFFS, INVESTING_CATEGORY]);
  assert.equal(disabledCategories({ off: [], on: [] }).has(ONE_OFFS), true);
});

test("One-offs switched on counts everywhere like any other category", () => {
  const rows = withFlight();
  const loaded = load(rows, allCategoriesOn());
  assert.ok(loaded.every((row) => row.categoryOff === false));

  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  assert.ok(categories.includes(ONE_OFFS));
  assert.equal(totals[ONE_OFFS], 900);

  // In the analyzer, in the month, and in the average.
  const model = buildSpendAnalyzerModel({ rows: loaded, month: "2026-03", today: "2026-04-02" });
  const march = model.months.find((bar) => bar.month === "2026-03");
  assert.equal(march.total, 1000);
  assert.equal(model.monthTotal, 1000);
  assert.equal(model.average.average, (100 + 100 + 1000) / 3);
  assert.ok(model.breakdown.some((row) => row.name === ONE_OFFS));

  // And in the Averages tab, divided in like the rest.
  const averages = buildAveragesChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
    today: "2026-04-02",
  });
  assert.equal(averages.grandAvg, 1200 / 3);
  const bar = averages.bars.find((entry) => entry.category === ONE_OFFS);
  assert.equal(bar.amount, 900 / 3);
  assert.equal(bar.label, undefined, "no special label: it is an ordinary average now");
});

test("One-offs switched off leaves the totals, the average and the charts", () => {
  const rows = withFlight();
  const loaded = load(rows, { off: [], on: [] });
  const flight = loaded.find((row) => row.description === "DELTA AIR LINES");
  // The charge is still there, marked, and still editable.
  assert.ok(flight, "the charge stays in the list");
  assert.equal(flight.categoryOff, true);

  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  assert.equal(totals[ONE_OFFS], 0);
  assert.equal(Object.values(totals).reduce((sum, value) => sum + value, 0), 300);

  const model = buildSpendAnalyzerModel({ rows: loaded, month: "2026-03", today: "2026-04-02" });
  const march = model.months.find((bar) => bar.month === "2026-03");
  assert.equal(march.total, 100);
  assert.equal(model.monthTotal, 100);
  assert.equal(model.average.average, 100);
  assert.equal(model.breakdown.some((row) => row.name === ONE_OFFS), false);

  const averages = buildAveragesChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
    today: "2026-04-02",
  });
  assert.equal(averages.grandAvg, 100);
});

test("a switched-off charge is out of the month count as well as its money", () => {
  const rows = withFlight();
  const byMonth = monthTotals(load(rows, { off: [], on: [] }));
  assert.equal(byMonth.get("2026-03").total, 100);
  assert.equal(byMonth.get("2026-03").count, 1);
  const on = monthTotals(load(rows, allCategoriesOn()));
  assert.equal(on.get("2026-03").count, 2);
});

test("the caption is gone: an average is an average again", () => {
  const rows = withFlight();
  const model = buildSpendAnalyzerModel({ rows: load(rows, allCategoriesOn()), today: "2026-04-02" });
  assert.equal("hasOneOffs" in model, false);
  assert.equal("oneOffsTotal" in model, false);
});

test("One-offs keeps its own colour and series when it is on", () => {
  const rows = withFlight();
  const loaded = load(rows, allCategoriesOn());
  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  const model = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
  });
  assert.ok(model.plotCats.includes(ONE_OFFS));
  assert.equal(model.colors[ONE_OFFS], CATEGORY_COLORS[ONE_OFFS]);
  assert.equal(categoryColor(ONE_OFFS), CATEGORY_COLORS[ONE_OFFS]);
});

test("One-offs is still not the same thing as not spending", () => {
  const rows = withFlight();
  const flight = rows.find((row) => row.description === "DELTA AIR LINES");

  // Switched on: the flight is in the totals.
  const counted = load(rows, allCategoriesOn());
  assert.equal(counted.reduce((sum, row) => sum + row.amount, 0), 1200);

  // Marked not spending: gone from the totals entirely, whatever its switch says.
  const decisions = setTransactionDecision(emptyDecisions(), flight, { hidden: true });
  const hidden = loadTransactions({
    rows,
    decisions,
    useMerchantRules: true,
    disabled: disabledCategories(allCategoriesOn()),
  });
  assert.equal(hidden.reduce((sum, row) => sum + row.amount, 0), 300);
  assert.equal(hidden.some((row) => row.category === ONE_OFFS), false);
});

test("a credit filed as a one-off still reduces the month when it is on", () => {
  const rows = parse([
    ...MONTHS,
    { date: "03/20/2026", description: "DELTA AIR LINES", amount: "900.00", category: "One-offs" },
    { date: "03/28/2026", description: "DELTA REFUND", amount: "-900.00", category: "One-offs" },
  ]);
  const model = buildSpendAnalyzerModel({
    rows: load(rows, allCategoriesOn()),
    month: "2026-03",
    today: "2026-04-02",
  });
  const march = model.months.find((bar) => bar.month === "2026-03");
  assert.equal(march.total, 100);
});

test("switching One-offs off is the default, so it does not light the Filters dot", () => {
  const fresh = { off: [], on: [] };
  assert.equal(hasUserDisabled(fresh), false);
  assert.equal(disabledCategories(fresh).has(ONE_OFFS), true);
  // Turning it on and off again leaves no trace.
  const round = enableCategory(fresh, ONE_OFFS);
  assert.equal(hasUserDisabled(round), false);
  assert.equal(disabledCategories(round).has(ONE_OFFS), false);
});

test("the exclusion line names what is left out, and is empty when nothing is", () => {
  assert.equal(excludedLine(disabledCategories(allCategoriesOn())), "");
  assert.equal(
    excludedLine(disabledCategories({ off: [], on: [] })),
    "Excluding Investing, One-offs",
  );
  assert.equal(
    excludedLine(disabledCategories({ off: ["Travel"], on: [] })),
    "Excluding Investing, One-offs, Travel",
  );
  assert.equal(isCategoryOff(disabledCategories({ off: [], on: [] }), ONE_OFFS), true);
  assert.equal(isCategoryOff(disabledCategories(allCategoriesOn()), ONE_OFFS), false);
});
