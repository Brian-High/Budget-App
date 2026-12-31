/** The December breakdown: no payment rows, shares of gross, credits at the end. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assignTransactionIds } from "../js/dedupe.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { loadTransactions } from "../js/plot_categories.js";
import { buildSpendAnalyzerModel, isPaymentRow } from "../js/spend_analyzer.js";
import { moneyWhole, spendAnalyzerHtml } from "../js/spend_analyzer_view.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function decemberRows() {
  const files = SAMPLE_FILES.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  const rows = assignTransactionIds(importStatementFiles(files).transactions);
  return loadTransactions({ rows, useMerchantRules: true });
}

function december(options = {}) {
  return buildSpendAnalyzerModel({ rows: decemberRows(), month: "2026-12", ...options });
}

test("card payments never appear as a spending category row", () => {
  const model = december();
  const names = model.breakdown.map((row) => row.name);
  assert.ok(!names.includes("Payments"), "no Payments row");
  // The sample files three payments as "Payments and Credits", which used to
  // normalise to Other and show up as a -$730 row.
  assert.ok(!names.includes("Other"), "no Other row built from payments");
  assert.ok(model.breakdown.every((row) => row.amount > 0), "every row is spending");
});

test("payments are recognised by description, whatever the bank called them", () => {
  const rows = decemberRows().filter((row) => row.month === "2026-12");
  const payments = rows.filter((row) => isPaymentRow(row));
  assert.equal(payments.length, 3);
  assert.deepEqual(
    payments.map((row) => row.description).sort(),
    ["AUTOPAY PAYMENT", "INTERNET PAYMENT", "PAYMENT RECEIVED"],
  );
  // Their bank labels are all over the place; that is why the description is
  // what decides.
  assert.ok(new Set(payments.map((row) => row.raw_category)).size > 1);
});

test("the month total is spending only while the prompt is unanswered", () => {
  const model = december();
  const spending = decemberRows()
    .filter((row) => row.month === "2026-12" && !isPaymentRow(row))
    .reduce((sum, row) => sum + row.amount, 0);
  assert.ok(Math.abs(model.monthTotal - spending) < 1e-6);
  assert.ok(model.monthTotal > 0);
});

test("percentages are shares of gross spending and add up to 100", () => {
  const model = december();
  const sum = model.breakdown.reduce((total, row) => total + row.pct, 0);
  assert.ok(Math.abs(sum - 100) < 1e-6, `percents sum to ${sum}`);
  // And each is its amount over the gross, not over the net.
  const gross = model.breakdown.reduce((total, row) => total + row.amount, 0);
  for (const row of model.breakdown) {
    assert.ok(Math.abs(row.pct - (row.amount / gross) * 100) < 1e-6, row.name);
  }
});

test("answering the prompt with 'leave as they are' brings the payments back", () => {
  const model = december({ paymentsCounted: true });
  const names = model.breakdown.map((row) => row.name);
  assert.ok(names.includes("Payments"));
  // And the month total drops by exactly what the payments were.
  const off = december();
  const paid = off.monthTotal - model.monthTotal;
  assert.ok(Math.abs(paid - 1230) < 1e-6, `payments were ${paid}`);
});

test("a category that nets to a credit has no bar and no percentage", () => {
  const model = december({ paymentsCounted: true });
  const credits = model.breakdown.filter((row) => row.credit);
  assert.ok(credits.length >= 1, "the sample has at least one credit category");
  for (const row of credits) {
    assert.ok(row.amount <= 0, `${row.name} is not a credit`);
    assert.equal(row.pct, 0);
    assert.equal(row.pctLabel, "");
  }
  // Credits sit at the bottom, deepest first.
  const firstCredit = model.breakdown.findIndex((row) => row.credit);
  assert.ok(model.breakdown.slice(firstCredit).every((row) => row.credit));
  // And the spending rows above them keep their full shares.
  const sum = model.breakdown.reduce((total, row) => total + row.pct, 0);
  assert.ok(Math.abs(sum - 100) < 1e-6);
});

test("a credit row renders without a bar and says credit", () => {
  const model = december({ paymentsCounted: true });
  const credit = model.breakdown.find((row) => row.credit);
  const html = spendAnalyzerHtml({ model });
  const start = html.indexOf(`data-sa-row="${credit.name}"`);
  assert.ok(start > 0, "the credit row renders");
  const block = html.slice(start, html.indexOf("</button>", start));
  assert.ok(!block.includes("sa-row-bar"), "no bar on a credit row");
  assert.ok(!block.includes("%"), "no percentage on a credit row");
  assert.ok(block.includes("credit"), "the row says credit");
  assert.ok(block.includes(moneyWhole(credit.amount)), "the amount is shown");
});

test("negatives are written −$500, never $-500", () => {
  assert.equal(moneyWhole(-500), "−$500");
  assert.equal(moneyWhole(-1230), "−$1,230");
  assert.equal(moneyWhole(3024), "$3,024");
  // The rendered credit rows use the same form.
  const model = december({ paymentsCounted: true });
  const html = spendAnalyzerHtml({ model });
  assert.ok(!/\$-[\d,]+/.test(html), "no dollar-minus-number anywhere in the breakdown");
  assert.ok(html.includes("−$"));
});

test("the credit total is reported for the month", () => {
  const off = december();
  assert.equal(off.creditTotal, 0);
  const on = december({ paymentsCounted: true });
  assert.ok(on.creditTotal < 0);
  assert.ok(Math.abs(on.creditTotal - -1230) < 1e-6);
});

test("the merchant tab is not treated as credits", () => {
  // A merchant's total can go negative from a refund; that is not a category
  // losing its share, so the credit rule stays on the Category tab.
  const model = december({ tab: "merchant" });
  assert.ok(model.breakdown.every((row) => row.credit === false));
  assert.ok(model.breakdown.every((row) => row.pct >= 0));
});

test("no screen writes a negative as $-500", () => {
  // The whole app shares one convention. These are the formatters that build
  // money text; each must put the sign before the dollar.
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const moneyFn = app.slice(app.indexOf("function money(n)"), app.indexOf("function moneyExact"));
  assert.ok(!/`\$\$\{Number/.test(moneyFn), "money() must not prefix a bare $ to a negative");
  assert.match(moneyFn, /value < 0 \? `−\$/, "money() signs before the dollar");

  const layout = readFileSync(new URL("../js/chart_layout.js", import.meta.url), "utf8");
  const labelFn = layout.slice(layout.indexOf("export function moneyLabel"), layout.indexOf("export function compactMoney"));
  assert.match(labelFn, /value < 0 \? "−" : ""/, "moneyLabel() signs before the dollar");
});
