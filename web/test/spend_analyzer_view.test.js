/** Markup-level checks for the Spend analyzer view. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildFlowModel } from "../js/flow.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "../js/plot_categories.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";
import { barTone, moneyWhole, spendAnalyzerHtml } from "../js/spend_analyzer_view.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function categoryRows() {
  const files = SAMPLE_FILES.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  const rows = importStatementFiles(files).transactions;
  return dropEdgeCats(
    loadTransactions({
      rows,
      normalize: true,
      useMerchantRules: true,
      dropVenmoPaybacks: false,
      // The flow decides what is spending, so a card payment stays out.
      flows: buildFlowModel({ rows }),
    }),
  );
}

function render(overrides = {}) {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, ...overrides.model });
  return { model, html: spendAnalyzerHtml({ model, ...overrides.ctx }) };
}

test("a bar is rendered for every month, and the selected one is marked", () => {
  const { model, html } = render();
  const months = [...html.matchAll(/data-sa-month="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(months, model.months.map((bar) => bar.month));
  const selected = [...html.matchAll(/class="sa-month selected"[\s\S]*?data-sa-month="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(selected, [model.selected]);
  assert.ok(html.includes("aria-selected=\"true\""));
});

test("the summary shows the month name, transaction count and total", () => {
  const { model, html } = render({ model: { month: "2026-11" } });
  assert.ok(html.includes("November 2026"));
  assert.ok(html.includes(`${model.monthCount} transactions`));
  assert.ok(html.includes(moneyWhole(model.monthTotal)));
  assert.ok(html.includes("data-sa-month-total"));
});

test("breakdown rows carry a name, percent, amount and a proportional bar", () => {
  const { model, html } = render({ model: { tab: "merchant" } });
  for (const row of model.breakdown) {
    assert.ok(html.includes(`data-sa-row="${row.name}"`), row.name);
    // The markup escapes "<1%" as "&lt;1%", so compare on the unescaped text.
    if (!row.credit) {
      const shown = row.pctLabel.replace(/</g, "&lt;").replace(/>/g, "&gt;");
      assert.ok(html.includes(shown), `${row.name} pct`);
    }
    assert.ok(html.includes(moneyWhole(row.amount)), `${row.name} amount`);
  }
  // A credit row has no bar, so only the spending rows contribute a width.
  const widths = [...html.matchAll(/class="sa-row-fill" style="width:([\d.]+)%/g)].map((m) => Number(m[1]));
  assert.equal(widths.length, model.breakdown.filter((row) => !row.credit).length);
  for (let i = 1; i < widths.length; i += 1) {
    assert.ok(widths[i] <= widths[i - 1] + 1e-6, "proportional bars should not grow down the list");
  }
});

test("the Category and Merchant tabs both render, with one active", () => {
  const category = render({ model: { tab: "category" } }).html;
  assert.ok(category.includes('data-sa-tab="category"'));
  assert.ok(category.includes('data-sa-tab="merchant"'));
  assert.match(category, /class="sa-tab active" data-sa-tab="category"/);
  const merchant = render({ model: { tab: "merchant" } }).html;
  assert.match(merchant, /class="sa-tab active" data-sa-tab="merchant"/);
});

test("an expanded month or row embeds the supplied transaction list", () => {
  const monthOpen = render({ ctx: { monthOpen: true, monthTxHtml: '<div id="sa-month-tx-list">tx</div>' } }).html;
  assert.ok(monthOpen.includes('id="sa-month-tx-list"'));
  const rowOpen = render({ ctx: { rowName: "Groceries", rowTxHtml: '<div id="sa-row-tx-list">tx</div>' } }).html;
  assert.ok(rowOpen.includes('id="sa-row-tx-list"'));
  assert.ok(rowOpen.includes("sa-row-block open"));
});

test("the analyzer no longer carries its own card filter", () => {
  // The sidebar (or the mobile sheet) is the single place cards are filtered.
  const { html } = render();
  assert.ok(!html.includes("data-sa-accounts"));
  assert.ok(!html.includes("sa-accounts-panel"));
});

test("the analyzer no longer repeats the date range under its heading", () => {
  const { html } = render({ ctx: { subtitle: "Spending by category" } });
  assert.ok(!html.includes("sa-note"));
  assert.ok(!/year to date \(Jan 1/.test(html));
});

test("every breakdown row is rendered, with no Show all to hide the rest", () => {
  const { model, html } = render({ model: { tab: "merchant" } });
  // A row that is cut is a merchant the visitor cannot reach.
  assert.ok(model.breakdown.length > 6);
  assert.ok(!html.includes("data-sa-all"));
  const rendered = [...html.matchAll(/data-sa-row="/g)].length;
  assert.equal(rendered, model.breakdown.length);
});

test("bar tone fades from the largest row to the smallest", () => {
  assert.equal(barTone(0, 5), 1);
  assert.ok(barTone(1, 5) < barTone(0, 5));
  assert.ok(barTone(4, 5) < barTone(1, 5));
  assert.ok(barTone(4, 5) > 0.4);
  assert.equal(barTone(0, 1), 1);
});

test("money in the analyzer matches the category totals convention", () => {
  assert.equal(moneyWhole(3023.98), "$3,024");
  assert.equal(moneyWhole(0), "$0");
  assert.equal(moneyWhole(1234567.4), "$1,234,567");
});

test("the rendered order matches the model order for both tabs", () => {
  for (const tab of ["category", "merchant"]) {
    const { model, html } = render({ model: { tab, all: true } });
    const names = [...html.matchAll(/data-sa-row="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(names, model.breakdown.map((row) => row.name));
    for (let i = 1; i < model.breakdown.length; i += 1) {
      assert.ok(model.breakdown[i].amount <= model.breakdown[i - 1].amount);
    }
  }
});

test("core categories survive into the analyzer breakdown", () => {
  const { model } = render({ model: { all: true } });
  const names = model.breakdown.map((row) => row.name);
  assert.ok(CORE_CATEGORIES.some((category) => names.includes(category)));
});
