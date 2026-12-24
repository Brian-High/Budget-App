import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compactMoney,
  compactTickSpec,
  horizontalBarRange,
  moneyLabel,
  placeCategoryLabel,
} from "../js/chart_layout.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  aggregate,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "../js/plot_categories.js";
import {
  dropEdgePartialMonths as dropEdgeCards,
  loadMonthlyByCard,
} from "../js/plot_spending.js";
import { plotCategoriesPlotly, plotCategoryAveragesPlotly } from "../js/plotly_categories.js";
import { plotMonthlyPlotly } from "../js/plotly_spending.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

function sampleRows() {
  const files = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"].map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  return importStatementFiles(files).transactions;
}

function categoryInputs() {
  const loaded = dropEdgeCats(
    loadTransactions({
      rows: sampleRows(),
      normalize: true,
      useMerchantRules: true,
      dropVenmoPaybacks: false,
    }),
  );
  return aggregate(loaded, { always: CORE_CATEGORIES });
}

test("money helpers format totals and compact ticks", () => {
  assert.equal(moneyLabel(14933.91), "$14,934");
  assert.equal(moneyLabel(1244.49, { suffix: "/mo" }), "$1,244/mo");
  assert.equal(compactMoney(3000), "$3k");
  assert.equal(compactMoney(1500), "$1.5k");
  const ticks = compactTickSpec(3600);
  assert.ok(ticks.ticktext.includes("$3k") || ticks.ticktext.some((label) => label.endsWith("k")));
  const barTicks = compactTickSpec(14934 * 1.03);
  assert.ok(Math.max(...barTicks.tickvals) <= 14934 * 1.03);
});

test("category labels sit outside short bars and inside long bars", () => {
  const shortBar = placeCategoryLabel("Other", 200, 10000, 640);
  assert.equal(shortBar.xanchor, "left");
  assert.equal(shortBar.text, "Other");
  const longBar = placeCategoryLabel("Groceries", 9700, 10000, 640);
  assert.equal(longBar.xanchor, "right");
  assert.equal(longBar.text, "Groceries");
  const [, high] = horizontalBarRange(14934);
  assert.ok(high < 14934 * 1.08);
});

test("category total chart puts amounts on the left and names in the plot", () => {
  const [categories, totals, months, monthly] = categoryInputs();
  const { traces, layout } = plotCategoriesPlotly(categories, totals, months, monthly);
  const bar = traces[0];
  assert.equal(bar.orientation, "h");
  assert.equal(bar.text, undefined);
  assert.deepEqual(layout.yaxis.tickvals, bar.y);
  assert.ok(layout.yaxis.ticktext.every((label) => label.startsWith("$")));
  const names = layout.annotations.filter((note) => note.name === "category-label").map((note) => note.text);
  assert.deepEqual(new Set(names), new Set(bar.y));
  assert.ok(layout.margin.l <= 80);
  assert.ok(layout.margin.r <= 20);
  assert.ok(layout.xaxis.range[1] < Math.max(...bar.x) * 1.08);
});

test("category averages chart uses monthly amount ticks", () => {
  const [categories, totals, months, monthly] = categoryInputs();
  const { traces, layout } = plotCategoryAveragesPlotly(categories, totals, months, monthly);
  assert.ok(layout.yaxis.ticktext.every((label) => label.endsWith("/mo")));
  const names = layout.annotations.filter((note) => note.name === "category-label");
  assert.equal(names.length, traces[0].y.length);
  assert.ok(layout.margin.l <= 80);
});

test("monthly card chart keeps tight side margins", () => {
  const rows = sampleRows();
  let [months, cardNames, data] = loadMonthlyByCard({ rows, dropVenmoPaybacks: false });
  [months, data] = dropEdgeCards(months, data, { rows });
  const { layout } = plotMonthlyPlotly(months, cardNames, data);
  assert.ok(layout.margin.l <= 56);
  assert.ok(layout.margin.r <= 16);
  assert.equal(layout.yaxis.automargin, true);
});
