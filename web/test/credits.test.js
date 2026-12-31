/** Credits reduce their month, and a payment is a transfer rather than spending.
 *
 * This file used to test the "keep card payments out of your totals?" prompt.
 * That prompt is gone: a payment is now a transfer when the account statement
 * shows the money leaving, and a single lump when it does not, so there is
 * nothing left for the visitor to answer. What replaces it here is the flow
 * model, and the decision store it still defers to.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assignTransactionIds } from "../js/dedupe.js";
import { emptyDecisions, setTransactionDecision } from "../js/decisions.js";
import { buildFlowModel, flowForRow } from "../js/flow.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { looksLikePayment } from "../js/payments.js";
import { aggregate, loadTransactions } from "../js/plot_categories.js";
import { loadMonthlyByCard } from "../js/plot_spending.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const HEADER = "Date,Description,Amount,Category";

function csv(rows) {
  return [HEADER, ...rows.map((row) => `${row.date},${row.description},${row.amount},${row.category || "Other"}`), ""].join("\n");
}

function parse(rows) {
  return assignTransactionIds(
    importStatementFiles([["2026 Amex.csv", csv(rows)]]).transactions,
  );
}

function withFlows(rows) {
  return { rows, flows: buildFlowModel({ rows }) };
}

test("a refund reduces the month it landed in", () => {
  const rows = parse([
    { date: "03/02/2026", description: "AMAZON MARKETPLACE", amount: "42.00", category: "Merchandise" },
    { date: "03/09/2026", description: "AMAZON RETURN", amount: "-42.00", category: "Merchandise" },
    { date: "03/10/2026", description: "STARBUCKS", amount: "5.00", category: "Restaurant" },
  ]);
  const loaded = loadTransactions({ rows, useMerchantRules: true });
  assert.equal(loaded.length, 3);
  assert.equal(loaded.reduce((sum, row) => sum + row.amount, 0), 5);
});

test("a credit appears in the month total and the card total", () => {
  const rows = parse([
    { date: "03/02/2026", description: "AMAZON MARKETPLACE", amount: "42.00", category: "Merchandise" },
    { date: "03/09/2026", description: "AMAZON RETURN", amount: "-42.00", category: "Merchandise" },
  ]);
  const model = buildSpendAnalyzerModel({ rows, month: "2026-03", today: "2026-04-02" });
  assert.equal(model.monthTotal, 0);
  assert.equal(model.monthCount, 2);

  const [months, cards, data] = loadMonthlyByCard({ rows });
  assert.deepEqual(months, ["2026-03"]);
  assert.deepEqual(cards, ["Amex"]);
  assert.equal(data["2026-03"].Amex, 0);
});

test("the analyzer counts credits separately from charges", () => {
  const rows = parse([
    { date: "03/02/2026", description: "AMAZON MARKETPLACE", amount: "42.00", category: "Merchandise" },
    { date: "03/09/2026", description: "AMAZON RETURN", amount: "-42.00", category: "Merchandise" },
    { date: "03/10/2026", description: "STARBUCKS", amount: "5.00", category: "Restaurant" },
  ]);
  const model = buildSpendAnalyzerModel({ rows, month: "2026-03", today: "2026-04-02" });
  const march = model.months.find((bar) => bar.month === "2026-03");
  assert.equal(march.credits, 1);
  assert.equal(march.total, 5);
});

test("credits and charges still sum to the month total per category", () => {
  const rows = parse([
    { date: "03/02/2026", description: "AMAZON MARKETPLACE", amount: "42.00", category: "Merchandise" },
    { date: "03/09/2026", description: "AMAZON RETURN", amount: "-42.00", category: "Merchandise" },
  ]);
  const loaded = loadTransactions({ rows, useMerchantRules: true });
  const [, totals, months, monthly] = aggregate(loaded);
  const monthSum = Object.values(monthly[months[0]]).reduce((sum, value) => sum + value, 0);
  const totalSum = Object.values(totals).reduce((sum, value) => sum + value, 0);
  assert.equal(monthSum, totalSum);
  assert.equal(totalSum, 0);
});

test("a payment row is found, and a bill paid by card is not", () => {
  assert.equal(looksLikePayment("PAYMENT RECEIVED"), true);
  assert.equal(looksLikePayment("AUTOPAY PAYMENT"), true);
  assert.equal(looksLikePayment("AMEX EPAYMENT"), true);
  assert.equal(looksLikePayment("ONLINE BANKING TRANSFER TO CHECKING"), true);
  assert.equal(looksLikePayment("CARD PAYMENT THANK YOU"), true);
  // Spending that merely mentions a bill or a payment stays spending.
  assert.equal(looksLikePayment("WATER BILL PAYMENT"), false);
  assert.equal(looksLikePayment("WHOLEFDS MKT 102"), false);
  assert.equal(looksLikePayment("SPOTIFY USA"), false);
});

test("a card-side payment credit is a transfer, not spending and not a refund", () => {
  const rows = parse([
    { date: "01/27/2026", description: "PAYMENT RECEIVED", amount: "-500.00" },
    { date: "01/24/2026", description: "WHOLEFDS MKT 102", amount: "58.40" },
  ]);
  const { flows } = withFlows(rows);
  const payment = rows.find((row) => row.description === "PAYMENT RECEIVED");
  assert.equal(flowForRow(flows, payment).kind, "transfer");
  // Unmatched, because the account that paid it was not uploaded. The card side
  // stays not-spending either way: the card already shows what the money bought.
  assert.equal(flowForRow(flows, payment).matched, false);
  const loaded = loadTransactions({ rows, useMerchantRules: true, flows });
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].description, "WHOLEFDS MKT 102");
});

test("a charge marked income by hand leaves the totals and can be undone", () => {
  const rows = parse([
    { date: "01/27/2026", description: "SOME TRANSFER", amount: "-500.00" },
    { date: "01/24/2026", description: "WHOLEFDS MKT 102", amount: "58.40" },
    { date: "01/26/2026", description: "CORNER STORE", amount: "12.00" },
  ]);
  const plain = rows.find((row) => row.description === "WHOLEFDS MKT 102");
  const decisions = setTransactionDecision(emptyDecisions(), plain, { flow: "income" });
  const flowFor = (row) => (row.tx_id === plain.tx_id ? "income" : "");
  const after = loadTransactions({
    rows,
    decisions,
    useMerchantRules: true,
    flows: buildFlowModel({ rows, decisions, flowFor }),
  });
  assert.equal(after.length, 1, "the charge marked income is out of the totals");
  assert.equal(after[0].description, "CORNER STORE");

  // Undo is dropping the decision.
  const undone = loadTransactions({ rows, decisions: emptyDecisions(), useMerchantRules: true });
  assert.equal(undone.length, 3, "and both charges come back");
});

test("a transfer stays out of the card chart too", () => {
  const rows = parse([
    { date: "01/27/2026", description: "PAYMENT RECEIVED", amount: "-500.00" },
    { date: "01/24/2026", description: "WHOLEFDS MKT 102", amount: "58.40" },
  ]);
  const { flows } = withFlows(rows);
  const [, , data] = loadMonthlyByCard({ rows, flows });
  assert.equal(data["2026-01"].Amex, 58.4);
});

test("the sample statements match every card payment on both sides", () => {
  const names = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv", "2026 Checking.csv"];
  const files = names.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  const rows = assignTransactionIds(importStatementFiles(files).transactions);
  const model = buildFlowModel({ rows });

  // One payment per card per month, each shown twice.
  assert.equal(model.pairs.filter((pair) => pair.kind === "card").length, 36);
  assert.equal(model.counts.unmatched, 0);
  assert.equal(model.counts.matched, 72);

  // Every matched row is a transfer, so neither side is spending.
  const loaded = loadTransactions({ rows, useMerchantRules: true, flows: model });
  const paymentDescriptions = new Set([
    "AUTOPAY PAYMENT",
    "INTERNET PAYMENT",
    "PAYMENT RECEIVED",
    "CAPITAL ONE CARD PAYMENT",
    "DISCOVER PAYMENT",
    "AMEX EPAYMENT",
  ]);
  assert.equal(
    loaded.some((row) => paymentDescriptions.has(row.description)),
    false,
    "no payment survived into the spending rows",
  );
});

test("marking one payment not spending leaves the other payments alone", () => {
  const rows = parse([
    { date: "01/27/2026", description: "PAYMENT RECEIVED", amount: "-500.00" },
    { date: "01/25/2026", description: "AUTOPAY PAYMENT", amount: "-420.00" },
  ]);
  const first = rows.find((row) => row.description === "PAYMENT RECEIVED");
  const decisions = setTransactionDecision(emptyDecisions(), first, { hidden: true });
  const visible = loadTransactions({ rows, decisions, useMerchantRules: true });
  assert.equal(visible.length, 1);
  assert.equal(visible[0].description, "AUTOPAY PAYMENT");
});
