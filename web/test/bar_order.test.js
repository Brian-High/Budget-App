/** Largest value on top, in every mode of every horizontal bar chart. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { barOrder, isDescending, sortBarsDescending } from "../js/bar_order.js";
import { buildAveragesChartModel, buildCategoryChartModel } from "../js/chart_models.js";
import { horizontalBarsHtml } from "../js/html_bars.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  aggregate,
  categoriesRolledIntoOther,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "../js/plot_categories.js";
import { resolvePreset } from "../js/date_ranges.js";
import { buildFlowModel } from "../js/flow.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function sampleRows() {
  return importStatementFiles(
    SAMPLE_FILES.map((name) => [name, readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8")]),
  ).transactions;
}

function cardsOf(rows) {
  return [...new Set(rows.map((row) => row.card).filter(Boolean))].sort();
}

function loadedFor({ rows, mode = "merchant", cards = null, dateRange = null }) {
  const normalize = mode !== "raw";
  return dropEdgeCats(
    loadTransactions({
      rows,
      cards: cards ? new Set(cards) : null,
      normalize,
      useMerchantRules: mode !== "bank",
      dateRange,
      // The flow decides what is spending; without it a card payment would
      // still land in a category and the order test would be measuring it.
      flows: buildFlowModel({ rows }),
      dropVenmoPaybacks: false,
    }),
  );
}

function modelsFor(options) {
  const loaded = loadedFor(options);
  const always = options.mode === "raw" ? [] : CORE_CATEGORIES;
  const [categories, totals, months, monthly] = aggregate(loaded, { always });
  const nCats = Math.max(categories.length, 1);
  const out = [];
  for (const topN of [1, 3, 8, nCats]) {
    out.push({
      label: `category topN=${topN}`,
      model: buildCategoryChartModel(categories, totals, months, monthly, { topN, always }),
    });
    out.push({
      label: `averages topN=${topN}`,
      model: buildAveragesChartModel(categories, totals, months, monthly, { topN, always }),
    });
  }
  return out;
}

function assertDescending(bars, label) {
  assert.ok(bars.length > 0, `${label}: no bars`);
  assert.ok(isDescending(bars), `${label}: not largest-first — ${barOrder(bars).join(" > ")}`);
  for (let i = 1; i < bars.length; i += 1) {
    assert.ok(
      Number(bars[i].amount) <= Number(bars[i - 1].amount),
      `${label}: ${bars[i].category} (${bars[i].amount}) above ${bars[i - 1].category} (${bars[i - 1].amount})`,
    );
  }
}

const MODES = ["merchant", "bank", "raw"];

test("category and averages bars are largest-first in every categorization mode", () => {
  const rows = sampleRows();
  for (const mode of MODES) {
    for (const { label, model } of modelsFor({ rows, mode })) {
      assertDescending(model.bars, `${mode} ${label}`);
    }
  }
});

test("largest-first survives date presets, card filters and partial-month settings", () => {
  const rows = sampleRows();
  const allCards = cardsOf(rows);
  const presets = ["all", "ytd", "last_month", "last_3_months"];
  for (const preset of presets) {
    for (const mode of MODES) {
      for (const cards of [null, ["Amex"], ["Discover", "Journey"]]) {
        const dateRange = preset === "all" ? null : resolvePreset(preset, "2026-12-24");
        for (const { label, model } of modelsFor({ rows, mode, cards, dateRange })) {
          assertDescending(model.bars, `${mode} ${preset} ${cards ? cards.join("+") : "all cards"} ${label}`);
        }
      }
    }
  }
  assert.ok(allCards.length > 1);
});

test("partial-month trimming does not reorder bars", () => {
  const rows = sampleRows();
  const kept = loadedFor({ rows });
  const trimmed = dropEdgeCats(kept);
  const build = (loaded) => {
    const [categories, totals, months, monthly] = aggregate(loaded, { always: CORE_CATEGORIES });
    return buildCategoryChartModel(categories, totals, months, monthly, { topN: 8, always: CORE_CATEGORIES });
  };
  assertDescending(build(kept).bars, "keep partial");
  assertDescending(build(trimmed).bars, "trim partial");
});

test("the rendered bar list is largest-first even when handed unsorted bars", () => {
  const unsorted = [
    { category: "Small", amount: 10, color: "#111" },
    { category: "Big", amount: 900, color: "#222" },
    { category: "Middle", amount: 400, color: "#333" },
  ];
  const html = horizontalBarsHtml({ bars: unsorted });
  const names = [...html.matchAll(/data-hbar="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(names, ["Big", "Middle", "Small"]);
  const amounts = [...html.matchAll(/data-amount="([^"]+)"/g)].map((match) => Number(match[1]));
  assert.ok(isDescending(amounts.map((amount) => ({ amount }))));
});

test("equal values fall back to a stable name order", () => {
  const tied = [
    { category: "Zebra", amount: 100 },
    { category: "Apple", amount: 100 },
    { category: "Big", amount: 500 },
  ];
  assert.deepEqual(barOrder(sortBarsDescending(tied)), ["Big", "Apple", "Zebra"]);
  assert.deepEqual(barOrder(sortBarsDescending(tied.slice().reverse())), ["Big", "Apple", "Zebra"]);
});

test("the analyzer breakdown is largest-first in both tabs", () => {
  const rows = loadedFor({ rows: sampleRows() });
  for (const tab of ["category", "merchant"]) {
    const model = buildSpendAnalyzerModel({ rows, tab });
    assertDescending(model.breakdown, `analyzer ${tab}`);
  }
});

test("rolled-into-Other rows keep their own descending order", () => {
  const rows = sampleRows();
  for (const mode of MODES) {
    const loaded = loadedFor({ rows, mode });
    const always = mode === "raw" ? [] : CORE_CATEGORIES;
    const [categories, totals] = aggregate(loaded, { always });
    const [, , detail] = categoriesRolledIntoOther(categories, totals, 3, always);
    const totalsOnly = detail.map((row) => ({ amount: Number(row.total) }));
    assert.ok(isDescending(totalsOnly), `${mode}: Other detail not descending`);
  }
});
