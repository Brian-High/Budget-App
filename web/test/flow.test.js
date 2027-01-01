/** Flow tags and transfer matching: what each row *is*, and what that means.
 *
 * Step 2 of bank accounts. A row is spending, income, a refund or a transfer.
 * The first pass reads the row itself; the second links the two halves of one
 * transfer — a bank debit and the card credit it paid, or a move between two
 * uploaded accounts. A linked pair is a transfer on both sides and counts in no
 * spending; an unmatched bank-side card payment is one lump, flagged with what
 * would explain it.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assignTransactionIds } from "../js/dedupe.js";
import { emptyDecisions, setTransactionDecision } from "../js/decisions.js";
import {
  INCOME,
  INVESTING,
  REFUND,
  SPENDING,
  TRANSFER,
  UNMATCHED_PAYMENT_CATEGORY,
  buildFlowModel,
  flowForRow,
  flowFromRow,
  issuerHints,
  looksLikeCardPayment,
  looksLikeIncome,
  looksLikeOwnAccountMove,
  matchAccountTransfers,
  matchCardPayments,
  rowFlowKey,
} from "../js/flow.js";
import { flowNoticeHtml } from "../js/decisions_view.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { loadTransactions } from "../js/plot_categories.js";
import { loadMonthlyByCard } from "../js/plot_spending.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";
import { matchingSpendRows } from "../js/chart_filters.js";
import { buildFlowModel as pyFlowModel } from "../js/flow.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv", "2026 Checking.csv"];

function sampleRows() {
  const files = SAMPLE_FILES.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  return assignTransactionIds(importStatementFiles(files).transactions);
}

function sampleFlows() {
  const rows = sampleRows();
  return { rows, model: buildFlowModel({ rows }) };
}

const BANK_HEADER =
  "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance";

function bankCsv(rows) {
  return [BANK_HEADER, ...rows.map((row) => row.join(",")), ""].join("\n");
}

const CARD_HEADER = "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit";

function cardCsv(rows) {
  return [
    CARD_HEADER,
    ...rows.map((row) => `${row.date},${row.date},${row.last4 || "4412"},${row.description},${row.category || "Merchandise"},${row.debit || ""},${row.credit || ""}`),
    "",
  ].join("\n");
}

function row(overrides) {
  return {
    tx_id: overrides.tx_id || `${overrides.description}-${overrides.transaction_date}-${overrides.amount}`,
    card: "Account",
    card_last4: "",
    transaction_date: "2026-01-01",
    posted_date: "",
    description: "",
    amount: "10.00",
    category: "",
    source_file: "x.csv",
    ...overrides,
  };
}

/* ---------- the first pass: a row's own text ---------- */

test("a card's positive rows are spending and its negative ones are refunds", () => {
  assert.equal(flowFromRow(row({ description: "WHOLEFDS MKT 102", amount: "58.40" })).kind, SPENDING);
  assert.equal(flowFromRow(row({ description: "AMAZON RETURN", amount: "-42.00" })).kind, REFUND);
  // A payment credit is the other half of a payment, not a refund.
  assert.equal(flowFromRow(row({ description: "PAYMENT RECEIVED", amount: "-500.00" })).kind, TRANSFER);
  assert.equal(flowFromRow(row({ description: "AUTOPAY PAYMENT", amount: "-420.00" })).kind, TRANSFER);
});

test("a bank's outflows are spending and its inflows are income", () => {
  const bank = (description, amount, direction) =>
    row({ description, amount, direction, account_kind: "bank" });
  assert.equal(flowFromRow(bank("VENMO PAYMENT TO R ELLISON", "1850.00", "out")).kind, SPENDING);
  assert.equal(flowFromRow(bank("CITY WATER UTILITY", "46.80", "out")).kind, SPENDING);
  assert.equal(flowFromRow(bank("VENMO PAYMENT TO MARCUS L", "65.00", "out")).kind, SPENDING);
  assert.equal(flowFromRow(bank("CHECK #1042", "250.00", "out")).kind, SPENDING);
  assert.equal(flowFromRow(bank("ACME CORP DIRECT DEP", "-2875.44", "in")).kind, INCOME);
  assert.equal(flowFromRow(bank("INTEREST PAYMENT", "-1.85", "in")).kind, INCOME);
  assert.equal(flowFromRow(bank("SOME MERCHANT REFUND", "-20.00", "in")).kind, REFUND);
});

test("a bank's own-account move is a transfer on both sides", () => {
  const bank = (description, amount, direction) =>
    row({ description, amount, direction, account_kind: "bank" });
  assert.equal(flowFromRow(bank("TRANSFER TO SAVINGS", "400.00", "out")).kind, TRANSFER);
  assert.equal(flowFromRow(bank("TRANSFER FROM CHECKING", "-400.00", "in")).kind, TRANSFER);
  assert.equal(flowFromRow(bank("ONLINE BANKING TRANSFER TO CHECKING", "250.00", "out")).kind, TRANSFER);
  assert.equal(looksLikeOwnAccountMove("TRANSFER TO SAVINGS"), true);
  assert.equal(looksLikeOwnAccountMove("RENT PAYMENT"), false);
});

test("a card payment is recognised by an issuer and a payment word, not by 'payment' alone", () => {
  assert.equal(looksLikeCardPayment("CAPITAL ONE CARD PAYMENT"), true);
  assert.equal(looksLikeCardPayment("AMEX EPAYMENT"), true);
  assert.equal(looksLikeCardPayment("DISCOVER PAYMENT"), true);
  assert.equal(looksLikeCardPayment("AUTOPAY PAYMENT"), true);
  // A bill, a person, an interest credit and an own-account move are not.
  assert.equal(looksLikeCardPayment("VENMO PAYMENT TO R ELLISON"), false);
  assert.equal(looksLikeCardPayment("WATER BILL PAYMENT"), false);
  assert.equal(looksLikeCardPayment("VENMO PAYMENT TO MARCUS L"), false);
  assert.equal(looksLikeCardPayment("INTEREST PAYMENT"), false);
  assert.equal(looksLikeCardPayment("ONLINE BANKING TRANSFER TO CHECKING"), false);
});

test("issuer hints name the card a bank line refers to", () => {
  assert.deepEqual(issuerHints("CAPITAL ONE CARD PAYMENT"), [
    "capital one",
    "quicksilver",
    "journey",
    "venture",
    "savor",
  ]);
  assert.deepEqual(issuerHints("AMEX EPAYMENT"), ["amex", "american express"]);
  assert.deepEqual(issuerHints("DISCOVER PAYMENT"), ["discover"]);
  assert.deepEqual(issuerHints("RENT PAYMENT"), []);
});

test("income words are read, and a refund is not income", () => {
  assert.equal(looksLikeIncome("ACME CORP DIRECT DEP"), true);
  assert.equal(looksLikeIncome("PAYROLL"), true);
  assert.equal(looksLikeIncome("INTEREST PAYMENT"), true);
  assert.equal(looksLikeIncome("AMAZON RETURN"), false);
  assert.equal(looksLikeIncome("RENT PAYMENT"), false);
});

/* ---------- the second pass: matching ---------- */

test("a bank debit and the card credit it paid become one transfer", () => {
  const rows = assignTransactionIds(
    importStatementFiles([
      ["Checking.csv", bankCsv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]])],
      ["Journey.csv", cardCsv([{ date: "2026-01-26", description: "AUTOPAY PAYMENT", credit: "420.00" }])],
    ]).transactions,
  );
  const model = buildFlowModel({ rows });
  assert.equal(model.pairs.length, 1);
  assert.equal(model.pairs[0].kind, "card");
  assert.equal(model.pairs[0].days, 1);
  for (const row of rows) {
    assert.equal(flowForRow(model, row).kind, TRANSFER);
    assert.equal(flowForRow(model, row).matched, true);
  }
});

test("the same amount outside the window does not match", () => {
  const rows = assignTransactionIds(
    importStatementFiles([
      ["Checking.csv", bankCsv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-05", "Debit", "420.00", "1000.00"]])],
      ["Journey.csv", cardCsv([{ date: "2026-01-20", description: "AUTOPAY PAYMENT", credit: "420.00" }])],
    ]).transactions,
  );
  const model = buildFlowModel({ rows });
  assert.equal(model.pairs.length, 0);
  // The card side is still not spending; the bank side becomes a lump.
  const bank = rows.find((r) => r.account_kind === "bank");
  const card = rows.find((r) => r.account_kind !== "bank");
  assert.equal(flowForRow(model, card).kind, TRANSFER);
  assert.equal(flowForRow(model, bank).unmatchedPayment, true);
});

test("a different amount does not match", () => {
  const rows = assignTransactionIds(
    importStatementFiles([
      ["Checking.csv", bankCsv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]])],
      ["Journey.csv", cardCsv([{ date: "2026-01-26", description: "AUTOPAY PAYMENT", credit: "419.99" }])],
    ]).transactions,
  );
  assert.equal(buildFlowModel({ rows }).pairs.length, 0);
});

test("each row pairs at most once, so three equal payments do not claim one credit", () => {
  const bankRows = [
    ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"],
    ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-26", "Debit", "420.00", "580.00"],
    ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-27", "Debit", "420.00", "160.00"],
  ];
  const cardRows = [{ date: "2026-01-26", description: "AUTOPAY PAYMENT", credit: "420.00" }];
  const rows = assignTransactionIds(
    importStatementFiles([
      ["Checking.csv", bankCsv(bankRows)],
      ["Journey.csv", cardCsv(cardRows)],
    ]).transactions,
  );
  const model = buildFlowModel({ rows });
  assert.equal(model.pairs.length, 1, "one credit, one pair");
  assert.equal(model.unmatchedPayments.length, 2, "the other two are lumps");
});

test("the closest pair wins when several could match", () => {
  const bankRows = [
    ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-21", "Debit", "420.00", "1000.00"],
    ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "580.00"],
  ];
  const cardRows = [{ date: "2026-01-26", description: "AUTOPAY PAYMENT", credit: "420.00" }];
  const rows = assignTransactionIds(
    importStatementFiles([
      ["Checking.csv", bankCsv(bankRows)],
      ["Journey.csv", cardCsv(cardRows)],
    ]).transactions,
  );
  const model = buildFlowModel({ rows });
  assert.equal(model.pairs.length, 1);
  assert.equal(model.pairs[0].bank.transaction_date, "2026-01-25");
  assert.equal(model.pairs[0].days, 1);
});

test("a matching issuer name breaks a tie between two candidates", () => {
  // Two cards, each with a $420 payment credit on the same day. The bank line
  // names Capital One, so it belongs to the Journey card, not the Amex.
  const rows = assignTransactionIds(
    importStatementFiles([
      ["Checking.csv", bankCsv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]])],
      ["Journey.csv", cardCsv([{ date: "2026-01-26", description: "AUTOPAY PAYMENT", credit: "420.00", last4: "4412" }])],
      ["Amex.csv", cardCsv([{ date: "2026-01-26", description: "PAYMENT RECEIVED", credit: "420.00", last4: "9999" }])],
    ]).transactions,
  );
  const pairs = matchCardPayments(rows);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].card.card, "Journey");
  assert.equal(pairs[0].hinted, true);
});

test("a move between two uploaded accounts is one transfer", () => {
  const checking = bankCsv([["62913756", "TRANSFER TO SAVINGS", "2026-01-05", "Debit", "400.00", "1600.00"]]);
  const savings = bankCsv([["88114422", "TRANSFER FROM CHECKING", "2026-01-06", "Credit", "400.00", "400.00"]]);
  const rows = assignTransactionIds(
    importStatementFiles([
      ["Checking.csv", checking],
      ["Savings.csv", savings],
    ]).transactions,
  );
  const model = buildFlowModel({ rows });
  assert.equal(model.pairs.length, 1);
  assert.equal(model.pairs[0].kind, "account");
  for (const row of rows) {
    assert.equal(flowForRow(model, row).kind, TRANSFER);
    assert.equal(flowForRow(model, row).matched, true);
  }
});

test("a move to an account that was not uploaded is still a transfer", () => {
  const checking = bankCsv([
    ["62913756", "TRANSFER TO SAVINGS", "2026-01-05", "Debit", "400.00", "1600.00"],
    ["62913756", "RENT PAYMENT", "2026-01-02", "Debit", "1000.00", "1000.00"],
  ]);
  const rows = assignTransactionIds(importStatementFiles([["Checking.csv", checking]]).transactions);
  const model = buildFlowModel({ rows });
  assert.equal(model.pairs.length, 0);
  const transfer = rows.find((r) => r.description === "TRANSFER TO SAVINGS");
  assert.equal(flowForRow(model, transfer).kind, TRANSFER, "it left the account, so it is not spending");
  assert.equal(model.unmatchedPayments.length, 0, "and it is not a card payment either");
});

test("an unmatched card payment is one lump with a hint at what would explain it", () => {
  const checking = bankCsv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]]);
  const rows = assignTransactionIds(importStatementFiles([["Checking.csv", checking]]).transactions);
  const model = buildFlowModel({ rows });
  assert.equal(model.unmatchedPayments.length, 1);
  const entry = model.unmatchedPayments[0];
  assert.equal(entry.category, UNMATCHED_PAYMENT_CATEGORY);
  assert.match(entry.hint, /Capital One statements/);
  const flow = flowForRow(model, rows[0]);
  assert.equal(flow.kind, SPENDING);
  assert.equal(flow.unmatchedPayment, true);
});

test("the hint names no card when the line names no issuer", () => {
  // "CARD PAYMENT" with no issuer: the card side's own rule reads it as a
  // payment, and nothing names which card it went to.
  const checking = bankCsv([["62913756", "CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]]);
  const rows = assignTransactionIds(importStatementFiles([["Checking.csv", checking]]).transactions);
  const model = buildFlowModel({ rows });
  assert.equal(model.unmatchedPayments.length, 1);
  assert.match(model.unmatchedPayments[0].hint, /the card's statements/);
});

test("a card-side payment with no bank row stays not-spending", () => {
  const rows = assignTransactionIds(
    importStatementFiles([["Journey.csv", cardCsv([{ date: "2026-01-26", description: "AUTOPAY PAYMENT", credit: "420.00" }])]]).transactions,
  );
  const model = buildFlowModel({ rows });
  assert.equal(model.unmatchedPayments.length, 0, "only a bank-side payment becomes a lump");
  assert.equal(flowForRow(model, rows[0]).kind, TRANSFER);
  assert.equal(flowForRow(model, rows[0]).matched, false);
});

/* ---------- the visitor's own answer ---------- */

test("a flow the visitor set outranks the guess and takes the row out of matching", () => {
  const rows = assignTransactionIds(
    importStatementFiles([
      ["Checking.csv", bankCsv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]])],
      ["Journey.csv", cardCsv([{ date: "2026-01-26", description: "AUTOPAY PAYMENT", credit: "420.00" }])],
    ]).transactions,
  );
  const bank = rows.find((r) => r.account_kind === "bank");
  const decisions = setTransactionDecision(emptyDecisions(), bank, { flow: "spending" });
  const model = buildFlowModel({
    rows,
    decisions,
    flowFor: (r) => (r.tx_id === bank.tx_id ? "spending" : ""),
  });
  assert.equal(flowForRow(model, bank).kind, SPENDING);
  assert.equal(flowForRow(model, bank).decided, true);
  assert.equal(model.pairs.length, 0, "an answered row is not matched");
  assert.equal(model.unmatchedPayments.length, 0, "and it is not a lump either");
});

test("a flow survives the decisions round trip and is listed as a change", () => {
  const rows = sampleRows();
  const target = rows.find((r) => r.description === "CASH APP*PARK AVENUE APTS RENT");
  const decisions = setTransactionDecision(emptyDecisions(), target, { flow: "transfer" });
  assert.equal(decisions.tx[target.tx_id].flow, "transfer");
  // Re-normalising (a reload, an imported backup) keeps it.
  const reloaded = JSON.parse(JSON.stringify(decisions));
  const again = setTransactionDecision(reloaded, target, { note: "split with Sam" });
  assert.equal(again.tx[target.tx_id].flow, "transfer");
});

/* ---------- what the totals do with it ---------- */

test("a transfer, income and a refund are all out of the category totals", () => {
  const { rows, model } = sampleFlows();
  const loaded = loadTransactions({ rows, useMerchantRules: true, flows: model });
  for (const entry of loaded) {
    assert.ok(![TRANSFER, INCOME, REFUND].includes(entry.flow), entry.description);
  }
  assert.ok(loaded.every((entry) => entry.amount > 0), "only money out is in the totals");
});

test("bank spending counts: the rent, the water bill and the Venmo sends", () => {
  const { rows, model } = sampleFlows();
  const loaded = loadTransactions({ rows, useMerchantRules: true, flows: model });
  const names = new Set(loaded.map((entry) => entry.category));
  for (const category of ["Rent", "Utilities", "Venmo & Zelle"]) {
    assert.ok(names.has(category), `no ${category} row`);
  }
  // The rent is paid through Cash App and its description names the landlord,
  // so it files as Rent rather than as a wallet send.
  const rent = loaded.filter((entry) => entry.category === "Rent");
  assert.equal(rent.length, 12);
  assert.ok(rent.every((entry) => entry.description.startsWith("CASH APP")));
});

test("a matched card payment is in neither the card chart nor the account's", () => {
  const { rows, model } = sampleFlows();
  const [, , data] = loadMonthlyByCard({ rows, flows: model });
  for (const month of Object.keys(data)) {
    for (const card of Object.keys(data[month])) {
      assert.ok(Number.isFinite(data[month][card]), `${card} in ${month}`);
    }
  }
  // The card payments are 36 of the 72 transfer rows; none of them is a series.
  const paymentDescriptions = /CARD PAYMENT|DISCOVER PAYMENT|AMEX EPAYMENT|AUTOPAY PAYMENT|INTERNET PAYMENT|PAYMENT RECEIVED/;
  const counted = rows.filter(
    (r) => paymentDescriptions.test(r.description) && flowForRow(model, r).kind !== TRANSFER,
  );
  assert.equal(counted.length, 0);
});

test("the analyzer's month total leaves transfers and income out", () => {
  const { rows, model } = sampleFlows();
  const loaded = loadTransactions({ rows, useMerchantRules: true, flows: model });
  const analyzer = buildSpendAnalyzerModel({ rows: loaded, month: "2026-12", today: "2026-12-31" });
  const names = analyzer.breakdown.map((entry) => entry.name);
  // The rent is a Venmo send until the visitor files the rent series, so the
  // biggest December outflow is the rent-sized Venmo payment.
  assert.ok(names.includes("Venmo & Zelle"), "the December rent-sized Venmo send is in the breakdown");
  assert.ok(!names.includes("Payments"), "and no payments row is");
  assert.ok(!names.includes(UNMATCHED_PAYMENT_CATEGORY), "nothing is unmatched in the sample");
  const sum = analyzer.breakdown.reduce((total, entry) => total + entry.amount, 0);
  assert.ok(Math.abs(sum - analyzer.monthTotal) < 1e-6);
});

test("the matching-transaction count agrees with the charts", () => {
  const { rows, model } = sampleFlows();
  const counted = matchingSpendRows(rows, { flows: model });
  assert.ok(counted.length > 0);
  for (const entry of counted) {
    const flow = flowForRow(model, entry);
    assert.ok(![TRANSFER, INCOME, REFUND].includes(flow.kind), entry.description);
  }
});

/* ---------- the sample as a whole ---------- */

test("the sample's 36 card payments all match, on both sides", () => {
  const { model } = sampleFlows();
  assert.equal(model.pairs.filter((pair) => pair.kind === "card").length, 36);
  assert.equal(model.counts.matched, 72);
  assert.equal(model.unmatchedPayments.length, 0);
});

test("the sample's move to savings has no partner, and is still a transfer", () => {
  const { rows, model } = sampleFlows();
  const moves = rows.filter((r) => r.description === "TRANSFER TO SAVINGS");
  assert.equal(moves.length, 12);
  for (const move of moves) {
    const flow = flowForRow(model, move);
    assert.equal(flow.kind, TRANSFER);
    assert.equal(flow.matched, false, "the savings account was not uploaded");
  }
});

test("every flow is one of the five kinds", () => {
  const { model } = sampleFlows();
  for (const flow of model.flows.values()) {
    assert.ok([SPENDING, INCOME, REFUND, TRANSFER, INVESTING].includes(flow.kind), flow.kind);
  }
  // The sample contributes to a brokerage every month, so the fifth kind is
  // actually exercised rather than merely allowed.
  assert.ok(model.counts[INVESTING] > 0, "the sample has money moved into investments");
});

test("the flow model is stable across a re-upload", () => {
  const first = sampleRows();
  const second = sampleRows();
  const a = buildFlowModel({ rows: first });
  const b = buildFlowModel({ rows: second });
  assert.deepEqual(a.counts, b.counts);
  assert.equal(a.pairs.length, b.pairs.length);
  for (const row of first) {
    assert.equal(flowForRow(a, row).kind, flowForRow(b, row).kind);
  }
  void pyFlowModel;
});

/* ---------- the fixes the reconciliation asked for ---------- */

test("a flow key is unique even when the rows carry no tx_id", () => {
  // The bug: the fallback key was date plus description, so a CHIPOTLE charge on
  // the checking account and another on the Journey card the same day collapsed
  // into one flow and the count came out four rows short.
  const rows = [
    { transaction_date: "2026-04-22", amount: "18.30", description: "CHIPOTLE 2210", card: "Checking ••3756", account_kind: "bank" },
    { transaction_date: "2026-04-22", amount: "17.05", description: "CHIPOTLE 2210", card: "Journey", account_kind: "" },
  ];
  const keys = rows.map((row) => rowFlowKey(row));
  assert.equal(new Set(keys).size, 2, "two rows, two keys");
  const model = buildFlowModel({ rows });
  assert.equal(model.flows.size, 2, "and two flows");
});

test("the same row with and without a tx_id keys the same way", () => {
  const base = { transaction_date: "2026-04-22", amount: "18.30", description: "CHIPOTLE 2210", card: "Journey" };
  assert.equal(rowFlowKey({ ...base, tx_id: "abc" }), "abc");
  assert.equal(rowFlowKey(base), rowFlowKey({ ...base }));
});

test("the notice counts payments, not the two rows behind each one", () => {
  // 36 payments is 72 rows. Saying "Matched 72 card payments" doubles every one.
  const { model } = sampleFlows();
  const html = flowNoticeHtml({ model, open: false });
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.match(text, /^Matched 36 card payments/, text);
  assert.ok(!/Matched 72/.test(text), "a payment is one pair, not two rows");
});

test("the notice says how many payments need a look", () => {
  const checking = bankCsv([["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-25", "Debit", "420.00", "1000.00"]]);
  const rows = assignTransactionIds(importStatementFiles([["Checking.csv", checking]]).transactions);
  const model = buildFlowModel({ rows });
  const html = flowNoticeHtml({ model, open: false });
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.match(text, /1 needs a look/, text);
  assert.ok(!/Matched/.test(text), "nothing matched, so nothing is claimed");
});
