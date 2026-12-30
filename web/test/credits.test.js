/** Credits reduce their month, and payments are offered rather than dropped. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assignTransactionIds } from "../js/dedupe.js";
import { emptyDecisions, setMerchantDecision, setTransactionDecision } from "../js/decisions.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  looksLikePayment,
  paymentCandidates,
  paymentSummary,
  unhandledPayments,
} from "../js/payments.js";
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

test("a refund reduces the month it landed in", () => {
  const rows = parse([
    { date: "03/02/2026", description: "AMAZON MARKETPLACE", amount: "42.00", category: "Merchandise" },
    { date: "03/09/2026", description: "AMAZON RETURN", amount: "-42.00", category: "Merchandise" },
    { date: "03/10/2026", description: "STARBUCKS", amount: "5.00", category: "Restaurant" },
  ]);
  assert.equal(rows.length, 3);
  const loaded = loadTransactions({ rows, useMerchantRules: true });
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

test("payments are grouped by merchant with a count and a total", () => {
  const rows = parse([
    { date: "01/27/2026", description: "PAYMENT RECEIVED", amount: "-500.00" },
    { date: "02/27/2026", description: "PAYMENT RECEIVED", amount: "-500.00" },
    { date: "01/25/2026", description: "AUTOPAY PAYMENT", amount: "-420.00" },
    { date: "01/24/2026", description: "WHOLEFDS MKT 102", amount: "58.40" },
  ]);
  const candidates = paymentCandidates(rows);
  assert.equal(candidates.length, 2);
  const received = candidates.find((entry) => entry.description === "PAYMENT RECEIVED");
  assert.equal(received.count, 2);
  assert.equal(received.total, 1000);
  assert.equal(paymentSummary(received), "2 charges · $1,000.00 · Amex");
});

test("a payment that already has a decision is not offered again", () => {
  const rows = parse([
    { date: "01/27/2026", description: "PAYMENT RECEIVED", amount: "-500.00" },
    { date: "01/25/2026", description: "AUTOPAY PAYMENT", amount: "-420.00" },
  ]);
  const fresh = unhandledPayments(rows, emptyDecisions());
  assert.equal(fresh.length, 2);
  const answered = setMerchantDecision(emptyDecisions(), "PAYMENT RECEIVED", { hidden: true });
  const after = unhandledPayments(rows, answered);
  assert.equal(after.length, 1);
  assert.equal(after[0].description, "AUTOPAY PAYMENT");
});

test("hiding a payment takes it out of the totals and can be undone", () => {
  const rows = parse([
    { date: "01/27/2026", description: "PAYMENT RECEIVED", amount: "-500.00" },
    { date: "01/24/2026", description: "WHOLEFDS MKT 102", amount: "58.40" },
  ]);
  const before = loadTransactions({ rows, useMerchantRules: true });
  assert.equal(before.length, 2);

  const decisions = setMerchantDecision(emptyDecisions(), "PAYMENT RECEIVED", { hidden: true });
  const after = loadTransactions({ rows, decisions, useMerchantRules: true });
  assert.equal(after.length, 1);
  assert.equal(after[0].description, "WHOLEFDS MKT 102");

  // Undo is dropping the decision.
  const undone = loadTransactions({ rows, decisions: emptyDecisions(), useMerchantRules: true });
  assert.equal(undone.length, 2);
});

test("a hidden payment stays out of the card chart too", () => {
  const rows = parse([
    { date: "01/27/2026", description: "PAYMENT RECEIVED", amount: "-500.00" },
    { date: "01/24/2026", description: "WHOLEFDS MKT 102", amount: "58.40" },
  ]);
  const decisions = setMerchantDecision(emptyDecisions(), "PAYMENT RECEIVED", { hidden: true });
  const [, , data] = loadMonthlyByCard({ rows, decisions });
  assert.equal(data["2026-01"].Amex, 58.4);
});

test("the sample statements offer their payments, and hide cleanly", () => {
  const names = ["2026 Journey.csv", "2026 Discover.csv", "2026 Amex.csv"];
  const files = names.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  const rows = assignTransactionIds(importStatementFiles(files).transactions);
  const candidates = paymentCandidates(rows);
  // Twelve payment rows per file in the bundled samples.
  assert.equal(candidates.reduce((sum, entry) => sum + entry.count, 0), 36);

  let decisions = emptyDecisions();
  for (const entry of candidates) {
    decisions = setMerchantDecision(decisions, entry.description, { hidden: true });
  }
  const visible = loadTransactions({ rows, decisions, useMerchantRules: true });
  assert.equal(visible.length, rows.length - 36);
  assert.equal(visible.every((row) => !looksLikePayment(row.description)), true);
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
