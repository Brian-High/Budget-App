import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  cardSpendTransactions,
  keepMonths,
  plotCategoryMembers,
  sortTransactions,
  sumAmounts,
  transactionsForMonthCard,
  transactionsForMonthCategory,
  transactionsForPlotCategory,
} from "../js/drilldown.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  aggregate,
  categoriesRolledIntoOther,
  dropEdgePartialMonths as dropEdgeCats,
  foldRemainderIntoOther,
  loadTransactions,
} from "../js/plot_categories.js";
import {
  dropEdgePartialMonths as dropEdgeCards,
  loadMonthlyByCard,
} from "../js/plot_spending.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

function close(actual, expected, epsilon = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
}

function sampleRows() {
  const files = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"].map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  return importStatementFiles(files).transactions;
}

function categoryRows() {
  return dropEdgeCats(
    loadTransactions({
      rows: sampleRows(),
      normalize: true,
      useMerchantRules: true,
      dropVenmoPaybacks: false,
    }),
  );
}

test("clicking Groceries returns the transactions that make the category bar", () => {
  const loaded = categoryRows();
  const [categories, totals, months, monthly] = aggregate(loaded, { always: CORE_CATEGORIES });
  const [named, remainder] = categoriesRolledIntoOther(categories, totals, 8, CORE_CATEGORIES);
  const [, barTotals] = foldRemainderIntoOther(named, remainder, totals, monthly, months);
  const groceries = transactionsForPlotCategory(loaded, "Groceries", named, remainder);
  assert.ok(groceries.length > 0);
  assert.ok(groceries.every((row) => row.category === "Groceries"));
  close(sumAmounts(groceries), barTotals.Groceries);
  close(sumAmounts(groceries), totals.Groceries);
});

test("clicking Other includes every category rolled into the Other bar", () => {
  const loaded = categoryRows();
  const [categories, totals, months, monthly] = aggregate(loaded, { always: CORE_CATEGORIES });
  const [named, remainder] = categoriesRolledIntoOther(categories, totals, 8, CORE_CATEGORIES);
  const [, barTotals] = foldRemainderIntoOther(named, remainder, totals, monthly, months);
  const members = plotCategoryMembers("Other", named, remainder);
  const other = transactionsForPlotCategory(loaded, "Other", named, remainder);
  assert.ok(remainder.length > 0);
  assert.deepEqual(new Set(members), new Set(remainder.concat(named.includes("Other") ? ["Other"] : [])));
  assert.ok(other.length > 0);
  assert.ok(other.every((row) => members.includes(row.category)));
  close(sumAmounts(other), barTotals.Other);
  close(
    sumAmounts(other),
    remainder.reduce((sum, category) => sum + (totals[category] || 0), 0) + (named.includes("Other") ? totals.Other || 0 : 0),
  );
});

test("month + category segment returns the stacked-bar transactions", () => {
  const loaded = categoryRows();
  const [categories, totals, months, monthly] = aggregate(loaded, { always: CORE_CATEGORIES });
  const [named, remainder] = categoriesRolledIntoOther(categories, totals, 8, CORE_CATEGORIES);
  const [, , monthlyPlot] = foldRemainderIntoOther(named, remainder, totals, monthly, months);
  const month = months.includes("2026-07") ? "2026-07" : months[0];
  const groceries = transactionsForMonthCategory(loaded, month, "Groceries", named, remainder);
  const other = transactionsForMonthCategory(loaded, month, "Other", named, remainder);
  assert.ok(groceries.every((row) => row.month === month && row.category === "Groceries"));
  close(sumAmounts(groceries), monthlyPlot[month].Groceries || 0);
  close(sumAmounts(other), monthlyPlot[month].Other || 0);
});

test("month + card segment returns the card-bar transactions", () => {
  const rows = sampleRows();
  let [months, cardNames, data] = loadMonthlyByCard({ rows, dropVenmoPaybacks: false });
  [months, data] = dropEdgeCards(months, data, { rows });
  const cardRows = keepMonths(cardSpendTransactions(rows), months);
  const month = months.includes("2026-07") ? "2026-07" : months[0];
  const card = cardNames[0];
  const matched = transactionsForMonthCard(cardRows, month, card);
  assert.ok(matched.length > 0);
  assert.ok(matched.every((row) => row.month === month && row.card === card));
  close(sumAmounts(matched), data[month][card] || 0);
  close(
    sumAmounts(cardRows.filter((row) => row.month === month)),
    cardNames.reduce((sum, name) => sum + (data[month][name] || 0), 0),
  );
});

test("transaction sort defaults can order by date or amount", () => {
  const rows = [
    { date: "2026-01-02", amount: 10 },
    { date: "2026-03-01", amount: 4 },
    { date: "2026-02-01", amount: 20 },
  ];
  assert.deepEqual(
    sortTransactions(rows, "date").map((row) => row.date),
    ["2026-03-01", "2026-02-01", "2026-01-02"],
  );
  assert.deepEqual(
    sortTransactions(rows, "amount").map((row) => row.amount),
    [20, 10, 4],
  );
});
