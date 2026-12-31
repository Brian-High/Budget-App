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
import { buildAveragesChartModel, buildCardChartModel, buildCategoryChartModel } from "../js/chart_models.js";
import { amountTick, placeBarName } from "../js/html_bars.js";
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
  assert.equal(placeBarName("Other", 200, 10000, 640), "outside");
  assert.equal(placeBarName("Groceries", 9700, 10000, 640), "inside");
});

test("category total chart puts amounts on the left and names in the plot", () => {
  const [categories, totals, months, monthly] = categoryInputs();
  const model = buildCategoryChartModel(categories, totals, months, monthly);
  assert.ok(model.bars.length > 0);
  // A positive tick starts with "$"; a negative one starts with "−$", never "$-".
  assert.ok(model.bars.every((bar) => /^(−)?\$/.test(amountTick(bar.amount))));
  assert.ok(model.bars.every((bar) => !amountTick(bar.amount).startsWith("$-")));
  assert.deepEqual(new Set(model.bars.map((bar) => bar.category)), new Set(model.plotCats));
  assert.equal(model.series[0].name, "Groceries");
  assert.ok(model.bars[0].amount >= model.bars[model.bars.length - 1].amount);
  assert.equal(model.totalsTitle, "Total spend by category");
});

test("category averages chart uses monthly amount ticks", () => {
  const [categories, totals, months, monthly] = categoryInputs();
  const model = buildAveragesChartModel(categories, totals, months, monthly);
  assert.ok(model.bars.every((bar) => amountTick(bar.amount, { suffix: "/mo" }).endsWith("/mo")));
  assert.equal(model.bars.length, model.plotCats.length);
  assert.equal(model.series[0].name, "Groceries");
});

test("monthly card chart keeps stacked totals and overlay series", () => {
  const rows = sampleRows();
  let [months, cardNames, data] = loadMonthlyByCard({ rows, dropVenmoPaybacks: false });
  [months, data] = dropEdgeCards(months, data, { rows });
  const model = buildCardChartModel(months, cardNames, data, { window: 3, barmode: "stack" });
  assert.equal(model.series.length, cardNames.length);
  assert.equal(model.totals.length, months.length);
  assert.equal(model.ma.length, months.length);
  assert.ok(model.avg > 0);
  assert.equal(model.barmode, "stack");
});
