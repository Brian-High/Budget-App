/** The December breakdown: no payment rows, shares of gross, credits at the end. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assignTransactionIds } from "../js/dedupe.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { buildFlowModel, flowForRow } from "../js/flow.js";
import { loadTransactions } from "../js/plot_categories.js";
import { buildSpendAnalyzerModel, isPaymentRow } from "../js/spend_analyzer.js";
import { moneyWhole, spendAnalyzerHtml } from "../js/spend_analyzer_view.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

// The card statements and the checking account, because a card payment is only
// a transfer when the bank debit that paid it is in the statements too.
const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv", "2026 Checking.csv"];

function sampleRows() {
  const files = SAMPLE_FILES.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  return assignTransactionIds(importStatementFiles(files).transactions);
}

function decemberRows() {
  const rows = sampleRows();
  return loadTransactions({ rows, useMerchantRules: true, flows: buildFlowModel({ rows }) });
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

test("a card payment is a transfer on both sides, whatever the bank called it", () => {
  // The card files its payment as "Payments and Credits"; the account files the
  // same money as "AMEX EPAYMENT". Both descriptions are all over the place,
  // which is why the amount and the date decide the match, not the wording.
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const december = rows.filter((row) => row.tx_id && String(row.transaction_date).startsWith("2026-12"));
  const payments = december.filter((row) => isPaymentRow(row) || flowForRow(flows, row)?.matched);
  assert.equal(payments.length, 6, "three payments, two sides each");
  for (const row of payments) {
    assert.equal(flowForRow(flows, row).kind, "transfer");
    assert.equal(flowForRow(flows, row).matched, true);
  }
});

test("the month total is spending, with neither side of a payment in it", () => {
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const model = december();
  const decemberCardSpending = rows
    .filter(
      (row) =>
        row.tx_id &&
        String(row.transaction_date).startsWith("2026-12") &&
        flowForRow(flows, row)?.kind === "spending",
    )
    .reduce((sum, row) => sum + Number(row.amount), 0);
  // Money moved into a brokerage is not spending, so the analyzer's month total
  // is exactly the spending rows and nothing else.
  assert.ok(Math.abs(model.monthTotal - decemberCardSpending) < 1e-6);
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

/**
 * A small December with one category that nets below zero.
 *
 * A card refund that carries a flow is left out of the month entirely, so the
 * credit branch is reached the other way: by a caller that passes rows without a
 * flow model (a drill-down, a test, an export), where a negative row still lands
 * in its category. The branch has to keep working for those.
 */
function creditRows() {
  const base = {
    card: "Amex",
    month: "2026-12",
    raw_category: "",
    note: "",
    decided: false,
    flow: "",
    flowHint: "",
    categoryOff: false,
  };
  return [
    { ...base, date: "2026-12-02", amount: 300, category: "Groceries", description: "WHOLEFDS", tx_id: "a" },
    { ...base, date: "2026-12-05", amount: 120, category: "Restaurant", description: "CHIPOTLE", tx_id: "b" },
    { ...base, date: "2026-12-09", amount: -400, category: "Travel", description: "DELTA REFUND", tx_id: "c" },
  ];
}

function creditModel() {
  return buildSpendAnalyzerModel({ rows: creditRows(), month: "2026-12" });
}

test("a refund that carries a flow is not spending of its own", () => {
  const rows = decemberRows();
  const withRefund = [...rows, {
    card: "Amex", month: "2026-12", date: "2026-12-09", amount: -4000,
    category: "Travel", raw_category: "", description: "DELTA AIR LINES REFUND",
    tx_id: "r1", note: "", decided: false, flow: "refund", flowHint: "", categoryOff: false,
  }];
  const model = buildSpendAnalyzerModel({ rows: withRefund, month: "2026-12" });
  assert.equal(model.creditTotal, 0, "a refund is not a credit row");
  const withoutRefund = buildSpendAnalyzerModel({ rows, month: "2026-12" });
  assert.equal(model.monthTotal, withoutRefund.monthTotal, "and it does not move the total");
});

test("a category that nets to a credit has no bar and no percentage", () => {
  const model = creditModel();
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
  const model = creditModel();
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
  const model = creditModel();
  const html = spendAnalyzerHtml({ model });
  assert.ok(!/\$-[-\d,]+/.test(html), "no dollar-minus-number anywhere in the breakdown");
  assert.ok(html.includes("−$"));
});

test("the credit total is reported for the month", () => {
  const off = december();
  assert.equal(off.creditTotal, 0);
  const on = creditModel();
  assert.ok(on.creditTotal < 0);
  assert.ok(Math.abs(on.creditTotal - -400) < 1e-6);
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
