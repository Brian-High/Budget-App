/** Category switches: what they exclude, where, and that they persist. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildAveragesChartModel, buildCategoryChartModel, buildCardChartModel } from "../js/chart_models.js";
import { filtersAreActive, matchingSpendRows } from "../js/chart_filters.js";
import {
  allCategoriesOn,
  defaultOffCategories,
  disableCategory,
  disabledCategories,
  enableCategory,
  excludedLine,
  hasUserDisabled,
  normalizeSwitches,
} from "../js/category_toggles.js";
import { assignTransactionIds } from "../js/dedupe.js";
import {
  countDecisions,
  emptyDecisions,
  exportDecisions,
  importDecisions,
  normalizeDecisions,
  setMerchantDecision,
} from "../js/decisions.js";
import { cardSpendTransactions } from "../js/drilldown.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { CORE_CATEGORIES, INVESTING_CATEGORY, ONE_OFFS, aggregate, loadTransactions } from "../js/plot_categories.js";
import { loadMonthlyByCard } from "../js/plot_spending.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const ALWAYS = [...CORE_CATEGORIES, ONE_OFFS];

/** One month, one charge in each of three categories. */
function rows() {
  const text = [
    "Date,Description,Amount,Category",
    "03/02/2026,WHOLEFDS MKT 102,100.00,Merchandise",
    "03/06/2026,SHELL OIL 12991,40.00,Gas/Automotive",
    "03/20/2026,DELTA AIR LINES,900.00,One-offs",
    "",
  ].join("\n");
  return assignTransactionIds(importStatementFiles([["2026 Amex.csv", text]]).transactions);
}

function load(switches) {
  return loadTransactions({
    rows: rows(),
    useMerchantRules: true,
    disabled: disabledCategories(switches),
  });
}

test("a category switched off is out of every total, and its charges stay", () => {
  const switches = disableCategory(disableCategory(allCategoriesOn(), "Travel"), "Gas");
  const loaded = load(switches);
  // Nothing is dropped: the same three charges are still there.
  assert.equal(loaded.length, 3);
  assert.equal(loaded.filter((row) => row.categoryOff).length, 1);

  const [categories, totals] = aggregate(loaded, { always: ALWAYS });
  assert.equal(totals.Gas, 0);
  assert.equal(Object.values(totals).reduce((sum, value) => sum + value, 0), 1000);
  assert.ok(categories.includes(ONE_OFFS));
});

test("the analyzer drops a switched-off category from bars, breakdown and average", () => {
  const switches = disableCategory(allCategoriesOn(), "Gas");
  const loaded = load(switches);
  const model = buildSpendAnalyzerModel({ rows: loaded, month: "2026-03", today: "2026-04-02" });
  const march = model.months.find((bar) => bar.month === "2026-03");
  assert.equal(march.total, 1000);
  assert.equal(model.monthTotal, 1000);
  assert.equal(model.average.average, 1000);
  assert.equal(model.breakdown.some((row) => row.name === "Gas"), false);
  // The percentages still add up to 100 of what is counted.
  const pct = model.breakdown.reduce((sum, row) => sum + row.pct, 0);
  assert.ok(Math.abs(pct - 100) < 1e-6);
});

test("the stacked category chart leaves the category out", () => {
  const loaded = load(disableCategory(allCategoriesOn(), "Gas"));
  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  const model = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
  });
  const gas = model.series.find((item) => item.name === "Gas");
  assert.equal(gas.values[0], 0);
  const total = model.series.reduce((sum, item) => sum + item.values[0], 0);
  assert.equal(total, 1000);
});

test("the Averages tab leaves the category out", () => {
  const loaded = load(disableCategory(allCategoriesOn(), "Gas"));
  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  const model = buildAveragesChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
    today: "2026-04-02",
  });
  assert.equal(model.grandAvg, 1000);
  assert.equal(model.bars.some((bar) => bar.category === "Gas" && bar.amount > 0), false);
});

test("the Cards tab leaves the category out of its totals", () => {
  const raw = rows();
  const without = loadMonthlyByCard({
    rows: raw,
    disabled: disabledCategories(disableCategory(allCategoriesOn(), "Gas")),
  });
  const withAll = loadMonthlyByCard({ rows: raw, disabled: disabledCategories(allCategoriesOn()) });
  assert.equal(without[2]["2026-03"].Amex, 1000);
  assert.equal(withAll[2]["2026-03"].Amex, 1040);
});

test("drill-down lists leave a switched-off category out", () => {
  const raw = rows();
  const kept = cardSpendTransactions(raw, {
    disabled: disabledCategories(disableCategory(allCategoriesOn(), "Gas")),
  });
  assert.equal(kept.length, 2);
  assert.equal(kept.some((row) => row.category === "Gas"), false);
});

test("a switched-off category is out of the matching-transaction count", () => {
  const loaded = load(disableCategory(allCategoriesOn(), "Gas"));
  const cards = new Set(["Amex"]);
  const counted = matchingSpendRows(loaded, { cards });
  assert.equal(counted.length, 2);
});

test("turning a category off counts as an active filter; the One-offs default does not", () => {
  const cards = ["Amex", "Journey"];
  const base = { preset: "ytd", selectedCards: null, cards };
  assert.equal(filtersAreActive({ ...base, categoriesOff: hasUserDisabled({ off: [], on: [] }) }), false);
  assert.equal(
    filtersAreActive({ ...base, categoriesOff: hasUserDisabled(disableCategory({ off: [], on: [] }, "Gas")) }),
    true,
  );
});

test("switches round-trip through the decisions record and the backup file", () => {
  let decisions = setMerchantDecision(emptyDecisions(), "SHELL OIL", { category: "Gas" });
  decisions = normalizeDecisions({
    ...decisions,
    categories: { off: ["Travel"], on: [ONE_OFFS, INVESTING_CATEGORY] },
  }).decisions;

  const payload = JSON.parse(JSON.stringify(exportDecisions(decisions)));
  assert.deepEqual(payload.decisions.categories, { off: ["Travel"], on: [ONE_OFFS, INVESTING_CATEGORY] });

  const back = importDecisions(payload);
  assert.equal(back.ok, true);
  assert.deepEqual(back.decisions.categories, { off: ["Travel"], on: [ONE_OFFS, INVESTING_CATEGORY] });
  // The switches resolve the same way after the round trip.
  assert.deepEqual(
    [...disabledCategories(back.decisions.categories)].sort(),
    ["Travel"],
  );
});

test("a backup with only switches is a valid changes file", () => {
  const result = importDecisions({ categories: { off: ["Travel"], on: [] } });
  assert.equal(result.ok, true);
  assert.equal(countDecisions(result.decisions), 1);
});

test("the One-offs default alone is not counted as a change", () => {
  // It is the default, so a fresh visitor has nothing to back up.
  assert.equal(countDecisions(emptyDecisions()), 0);
  const withOneOffsOn = normalizeDecisions({ categories: { off: [], on: [ONE_OFFS] } }).decisions;
  assert.equal(countDecisions(withOneOffsOn), 0);
});

test("stored switches are cleaned on the way in", () => {
  assert.deepEqual(normalizeSwitches(null), { off: [], on: [] });
  assert.deepEqual(normalizeSwitches({ off: [" Travel ", "Travel", "", null], on: 5 }), {
    off: ["Travel"],
    on: [],
  });
  assert.deepEqual(defaultOffCategories(), [ONE_OFFS, INVESTING_CATEGORY]);
  assert.equal(excludedLine(disabledCategories(allCategoriesOn())), "");
});
