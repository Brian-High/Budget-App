/** Stacked monthly chart: each month stacks its own largest segment at the bottom. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { CATEGORY_COLORS, CARD_COLORS } from "../js/palette.js";
import {
  CORE_CATEGORIES,
  aggregate,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "../js/plot_categories.js";
import { stackedOrder } from "../js/svg_charts.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function sampleRows() {
  return importStatementFiles(
    SAMPLE_FILES.map((name) => [name, readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8")]),
  ).transactions;
}

function categorySeries() {
  const loaded = dropEdgeCats(
    loadTransactions({
      rows: sampleRows(),
      normalize: true,
      useMerchantRules: true,
      dropVenmoPaybacks: false,
    }),
  );
  const [categories, totals, months, monthly] = aggregate(loaded, { always: CORE_CATEGORIES });
  const series = categories.map((name) => ({
    name,
    color: CATEGORY_COLORS[name] || "#000000",
    values: months.map((month) => monthly[month][name] || 0),
  }));
  return { series, months, monthly, categories, totals };
}

test("one month's stack runs largest at the bottom, descending upward", () => {
  const series = [
    { name: "Groceries", values: [100] },
    { name: "Gas", values: [50] },
    { name: "Travel", values: [75] },
  ];
  assert.deepEqual(
    stackedOrder(series, 0).map((item) => item.name),
    ["Groceries", "Travel", "Gas"],
  );
});

test("each month is ordered independently", () => {
  const series = [
    { name: "Groceries", values: [100, 5, 40] },
    { name: "Gas", values: [50, 90, 40] },
    { name: "Travel", values: [75, 5, 10] },
  ];
  assert.deepEqual(stackedOrder(series, 0).map((item) => item.name), ["Groceries", "Travel", "Gas"]);
  assert.deepEqual(stackedOrder(series, 1).map((item) => item.name), ["Gas", "Groceries", "Travel"]);
  assert.deepEqual(stackedOrder(series, 2).map((item) => item.name), ["Gas", "Groceries", "Travel"]);
});

test("zero and missing values never take a slot", () => {
  const series = [
    { name: "Groceries", values: [100, 0] },
    { name: "Gas", values: [0, 30] },
    { name: "Travel", values: [null, 10] },
  ];
  assert.deepEqual(stackedOrder(series, 0).map((item) => item.name), ["Groceries"]);
  assert.deepEqual(stackedOrder(series, 1).map((item) => item.name), ["Gas", "Travel"]);
  assert.deepEqual(stackedOrder(series, 5), []);
});

test("ties break by name so the order never jitters between renders", () => {
  const series = [
    { name: "Zebra", values: [40] },
    { name: "Apple", values: [40] },
    { name: "Mango", values: [40] },
  ];
  assert.deepEqual(stackedOrder(series, 0).map((item) => item.name), ["Apple", "Mango", "Zebra"]);
  assert.deepEqual(stackedOrder([...series].reverse(), 0).map((item) => item.name), ["Apple", "Mango", "Zebra"]);
});

test("stacking order does not depend on the series input order", () => {
  const base = [
    { name: "Groceries", values: [10, 90] },
    { name: "Gas", values: [80, 20] },
    { name: "Travel", values: [30, 50] },
    { name: "Other", values: [5, 1] },
  ];
  const shuffled = [base[2], base[0], base[3], base[1]];
  for (const index of [0, 1]) {
    assert.deepEqual(
      stackedOrder(base, index).map((item) => item.name),
      stackedOrder(shuffled, index).map((item) => item.name),
    );
  }
});

test("the real sample data stacks largest-first in every month", () => {
  const { series, months } = categorySeries();
  assert.ok(months.length > 1);
  months.forEach((month, monthIndex) => {
    const ordered = stackedOrder(series, monthIndex);
    assert.ok(ordered.length > 0, `${month} has no segments`);
    const values = ordered.map((item) => Number(item.values[monthIndex]) || 0);
    for (let i = 1; i < values.length; i += 1) {
      assert.ok(
        values[i] <= values[i - 1] + 1e-9,
        `${month}: ${ordered[i].name} (${values[i]}) sits below ${ordered[i - 1].name} (${values[i - 1]})`,
      );
    }
  });
});

test("a month's segments sum to the same total however they are ordered", () => {
  const { series, months, monthly } = categorySeries();
  months.forEach((month, monthIndex) => {
    const stacked = stackedOrder(series, monthIndex).reduce(
      (sum, item) => sum + (Number(item.values[monthIndex]) || 0),
      0,
    );
    const expected = Object.values(monthly[month]).reduce((sum, value) => sum + Number(value || 0), 0);
    assert.ok(Math.abs(stacked - expected) < 1e-6, `${month}: ${stacked} != ${expected}`);
  });
});

test("colours stay tied to the category, not to the stack position", () => {
  const { series, months } = categorySeries();
  const colorOf = Object.fromEntries(series.map((item) => [item.name, item.color]));
  months.forEach((month, monthIndex) => {
    for (const item of stackedOrder(series, monthIndex)) {
      assert.equal(item.color, colorOf[item.name], `${month}: ${item.name} changed colour`);
    }
  });
});

test("the bottom segment is the month's biggest category", () => {
  const { series, months, monthly } = categorySeries();
  months.forEach((month, monthIndex) => {
    const entries = Object.entries(monthly[month]).filter(([, value]) => Number(value) > 0);
    if (!entries.length) return;
    const biggest = entries.reduce((best, entry) => (Number(entry[1]) > Number(best[1]) ? entry : best));
    const bottom = stackedOrder(series, monthIndex)[0];
    assert.equal(bottom.name, biggest[0], `${month}: bottom should be ${biggest[0]}`);
    assert.ok(Math.abs(Number(bottom.values[monthIndex]) - Number(biggest[1])) < 1e-9);
  });
});

test("card stacks use the same per-month rule", () => {
  const series = [
    { name: "Amex", color: CARD_COLORS.Amex, values: [120, 40] },
    { name: "Discover", color: CARD_COLORS.Discover, values: [60, 200] },
    { name: "Journey", color: CARD_COLORS.Journey, values: [30, 90] },
  ];
  assert.deepEqual(stackedOrder(series, 0).map((item) => item.name), ["Amex", "Discover", "Journey"]);
  assert.deepEqual(stackedOrder(series, 1).map((item) => item.name), ["Discover", "Journey", "Amex"]);
  assert.equal(stackedOrder(series, 1)[0].color, CARD_COLORS.Discover);
});

test("hidden series drop out of the stack without disturbing the rest", () => {
  const series = [
    { name: "Groceries", values: [100] },
    { name: "Gas", values: [50] },
    { name: "Travel", values: [75] },
  ];
  const visible = series.filter((item) => item.name !== "Groceries");
  assert.deepEqual(stackedOrder(visible, 0).map((item) => item.name), ["Travel", "Gas"]);
});
