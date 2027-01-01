/** Money coming back: a repayment reduces what it paid for, and is not income. */

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import {
  decisionFor,
  emptyDecisions,
  exportDecisions,
  importDecisions,
  listDecisions,
  normalizeDecisions,
  removeDecision,
  setMerchantDecision,
  setSeriesDecision,
  setTransactionDecision,
} from "../js/decisions.js";
import { assignTransactionIds } from "../js/dedupe.js";
import { buildFlowModel, flowForRow } from "../js/flow.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { aggregate, displayCategoryFor, loadTransactions } from "../js/plot_categories.js";
import { buildCashFlowModel } from "../js/cash_flow.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";
import { defaultDisabledCategories } from "../js/category_toggles.js";
import { detectSeries, listSeries, seriesLine } from "../js/repeating.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const DEFAULT_OFF = defaultDisabledCategories();

/* ---------- helpers ---------- */

/** The sample, parsed once: re-reading four CSVs per test was most of the run. */
const SAMPLE_ROWS = (() => {
  const dir = new URL("../sample/", import.meta.url);
  const files = readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".csv"))
    .sort()
    .map((name) => [name, readFileSync(new URL(name, dir), "utf8")]);
  return assignTransactionIds(importStatementFiles(files).transactions);
})();

function sampleRows() {
  return SAMPLE_ROWS;
}

/** The flow model the app builds, decisions included. */
function flowsFor(rows, decisions) {
  return buildFlowModel({
    rows,
    decisions,
    flowFor: (row) => decisionFor(decisions, row).flow,
    repaymentFor: (row) => decisionFor(decisions, row).repaymentFor,
  });
}

/**
 * The sample's roommate series, filed as a repayment for Rent.
 *
 * Detection over a year of rows is the expensive part of these tests, and the
 * answer is the same every time, so it is worked out once.
 */
const REPAYMENT = (() => {
  const rows = SAMPLE_ROWS;
  const series = detectSeries(rows, { flowFor: (row) => flowForRow(buildFlowModel({ rows }), row) });
  const half = series.find((entry) => entry.direction === "in" && entry.amount === 925);
  assert.ok(half, "the roommate's half is detected");
  return { decisions: setSeriesDecision(emptyDecisions(), half, { flow: "repayment", repaymentFor: "Rent" }), half };
})();

function repaymentDecisions() {
  return REPAYMENT;
}

function loadedWith(rows, decisions) {
  return loadTransactions({
    rows,
    useMerchantRules: true,
    dropVenmoPaybacks: false,
    flows: flowsFor(rows, decisions),
    decisions,
    disabled: DEFAULT_OFF,
  });
}

/* ---------- the decision ---------- */

test("a repayment carries the category it pays back, and nothing else", () => {
  const rows = sampleRows();
  const credit = rows.find((row) => row.description === "VENMO PAYMENT FROM J KIM");
  const decisions = setTransactionDecision(emptyDecisions(), credit, {
    flow: "repayment",
    repaymentFor: "Rent",
  });
  const decision = decisionFor(decisions, credit);
  assert.equal(decision.flow, "repayment");
  assert.equal(decision.repaymentFor, "Rent");
  // A repayment is not a category: it is filed against the bill, not under a
  // heading of its own.
  assert.equal(decision.category, "");
});

test("leaving repayment clears the target, so a stale one cannot linger", () => {
  const rows = sampleRows();
  const credit = rows.find((row) => row.description === "VENMO PAYMENT FROM J KIM");
  let decisions = setTransactionDecision(emptyDecisions(), credit, {
    flow: "repayment",
    repaymentFor: "Rent",
  });
  decisions = setTransactionDecision(decisions, credit, { flow: "income" });
  assert.equal(decisions.tx[credit.tx_id].repaymentFor, "");
  assert.equal(decisionFor(decisions, credit).flow, "income");
});

test("a repayment survives the backup round trip", () => {
  const rows = sampleRows();
  const credit = rows.find((row) => row.description === "VENMO PAYMENT FROM J KIM");
  const decisions = setTransactionDecision(emptyDecisions(), credit, {
    flow: "repayment",
    repaymentFor: "Rent",
  });
  const payload = JSON.parse(JSON.stringify(exportDecisions(decisions)));
  const back = importDecisions(payload);
  assert.equal(back.ok, true);
  assert.equal(back.decisions.tx[credit.tx_id].repaymentFor, "Rent");
  assert.equal(decisionFor(back.decisions, credit).repaymentFor, "Rent");
});

test("a repayment with no target is dropped, not half-stored", () => {
  // It would take the money out of income and put it nowhere.
  const { decisions, dropped } = normalizeDecisions({
    tx: { t1: { flow: "repayment" } },
  });
  assert.equal(decisions.tx.t1, undefined);
  assert.equal(dropped, 1);
});

test("the change line says what a repayment pays back", () => {
  const rows = sampleRows();
  const credit = rows.find((row) => row.description === "VENMO PAYMENT FROM J KIM");
  const decisions = setTransactionDecision(emptyDecisions(), credit, {
    flow: "repayment",
    repaymentFor: "Rent",
  });
  const listed = listDecisions(decisions);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].flow, "repayment");
  assert.equal(listed[0].repaymentFor, "Rent");
});

/* ---------- spending mode ---------- */

test("a repayment reduces its category for the month it landed in", () => {
  const rows = sampleRows();
  const { decisions } = repaymentDecisions(rows);
  const loaded = loadedWith(rows, decisions);
  const rent = loaded.filter((row) => row.category === "Rent");
  // Twelve rents at the full amount, and twelve repayments as negatives.
  const charges = rent.filter((row) => row.amount > 0);
  const credits = rent.filter((row) => row.amount < 0);
  assert.equal(charges.length, 12);
  assert.equal(credits.length, 12);
  assert.ok(credits.every((row) => row.amount === -925));
  assert.ok(credits.every((row) => row.repaymentFor === "Rent"));
  // And the total is the half that was really the visitor's.
  const [categories, totals] = aggregate(loaded, { always: [] });
  assert.ok(categories.includes("Rent"));
  assert.ok(Math.abs(totals.Rent - 12 * 925) < 0.01, `Rent ${totals.Rent}`);
});

test("a repayment is not counted as spending of its own", () => {
  const rows = sampleRows();
  const { decisions } = repaymentDecisions(rows);
  const loaded = loadedWith(rows, decisions);
  // It is under Rent, as a negative, and not under Venmo & Zelle.
  const venmo = loaded.filter((row) => row.category === "Venmo & Zelle");
  assert.equal(venmo.length, 24, "the split and the friend only");
  assert.ok(venmo.every((row) => row.amount > 0));
});

test("the month's total and average move by the repayment", () => {
  const rows = sampleRows();
  const before = buildSpendAnalyzerModel({
    rows: loadedWith(rows, emptyDecisions()),
    month: "2026-12",
    today: "2026-12-31",
  });
  const { decisions } = repaymentDecisions(rows);
  const after = buildSpendAnalyzerModel({
    rows: loadedWith(rows, decisions),
    month: "2026-12",
    today: "2026-12-31",
  });
  assert.ok(Math.abs(before.monthTotal - after.monthTotal - 925) < 0.01);
  const rentRow = after.breakdown.find((row) => row.name === "Rent");
  assert.ok(rentRow, "Rent is in the breakdown");
  assert.ok(Math.abs(rentRow.amount - 925) < 0.01, `Rent ${rentRow.amount}`);
});

test("repayments beyond the category net to zero or below without hiding it", () => {
  // The owner's own worry: what if the money back is more than the bill? The
  // month reads negative rather than crashing or quietly dropping the row.
  const rows = sampleRows();
  const rentRows = rows.filter((row) => row.description === "CASH APP*PARK AVENUE APTS RENT");
  const credits = rows.filter((row) => row.description === "VENMO PAYMENT FROM J KIM");
  let decisions = emptyDecisions();
  // File two repayments against each month's rent: more back than was paid.
  for (const credit of credits) {
    decisions = setTransactionDecision(decisions, credit, { flow: "repayment", repaymentFor: "Rent" });
  }
  for (const rent of rentRows.slice(0, 6)) {
    decisions = setTransactionDecision(decisions, rent, { flow: "repayment", repaymentFor: "Rent" });
  }
  const loaded = loadedWith(rows, decisions);
  const [categories, totals] = aggregate(loaded, { always: [] });
  assert.ok(categories.includes("Rent"), "the category is still there");
  assert.ok(totals.Rent < 0, `Rent ${totals.Rent}, which is negative and still shown`);
  // And the analyzer does not throw, and keeps the row as a credit.
  const model = buildSpendAnalyzerModel({ rows: loaded, month: "2026-01", today: "2026-01-31" });
  const rentRow = model.breakdown.find((row) => row.name === "Rent");
  assert.ok(rentRow, "the Rent row survives");
  assert.ok(rentRow.credit, "and reads as a credit rather than a share");
  assert.equal(rentRow.pctLabel, "");
});

/* ---------- cash flow ---------- */

test("a repayment comes off money out rather than counting as money in", () => {
  const rows = sampleRows();
  const before = buildCashFlowModel({
    rows,
    flows: flowsFor(rows, emptyDecisions()),
    categoryFor: displayCategoryFor,
    isOff: (category) => DEFAULT_OFF.has(category),
  });
  const { decisions } = repaymentDecisions(rows);
  const after = buildCashFlowModel({
    rows,
    flows: flowsFor(rows, decisions),
    categoryFor: displayCategoryFor,
    isOff: (category) => DEFAULT_OFF.has(category),
  });
  assert.ok(Math.abs(before.totalIn - after.totalIn - 12 * 925) < 0.01, "out of money in");
  assert.ok(Math.abs(before.totalOut - after.totalOut - 12 * 925) < 0.01, "and off money out");
  // The honest part: what was kept does not move, and the rate stops being
  // flattered by money that was only passing through.
  assert.ok(Math.abs(before.net - after.net) < 0.01);
  assert.ok(after.savingsRate > before.savingsRate, "the rate says what was really kept");
});

test("the month detail shows a repayment as its own note, not as income", () => {
  const rows = sampleRows();
  const { decisions } = repaymentDecisions(rows);
  const model = buildCashFlowModel({
    rows,
    flows: flowsFor(rows, decisions),
    categoryFor: displayCategoryFor,
    month: "2026-12",
    isOff: (category) => DEFAULT_OFF.has(category),
  });
  const detail = model.selectedDetail;
  assert.ok(Math.abs(detail.repaidOut - 925) < 0.01);
  // It is not among the income sources: nobody paid the visitor for anything.
  const sources = detail.inSources.map((entry) => entry.name);
  assert.ok(!sources.includes("VENMO PAYMENT FROM J KIM"));
  // And the group it reduces reads as a net.
  const rent = detail.outCategories.find((entry) => entry.name === "Rent");
  assert.ok(rent, "Rent is an outflow group");
  assert.ok(Math.abs(rent.amount - 925) < 0.01, `Rent ${rent.amount}`);
});

/* ---------- the series rule ---------- */

test("an incoming series is detected and can be filed as a repayment", () => {
  const rows = sampleRows();
  const series = detectSeries(rows, { flowFor: (row) => flowForRow(buildFlowModel({ rows }), row) });
  const half = series.find((entry) => entry.direction === "in" && entry.amount === 925);
  assert.ok(half, "the roommate's half is a series");
  assert.equal(half.payeeKey, "VENMO");
  assert.equal(half.day, 3);
  assert.equal(half.count, 12);
  // It is on the list because it looks like a repayment, not because every
  // incoming series belongs there.
  assert.ok(listSeries(series).some((entry) => entry.id === half.id));
  assert.ok(seriesLine(half).startsWith("Venmo from J Kim"), seriesLine(half));
});

test("a repayment series rule answers for next month before there are three", () => {
  const rows = sampleRows();
  const { decisions, half } = repaymentDecisions(rows);
  // A future charge with nothing to detect from: the rule still files it.
  const next = {
    tx_id: "future-repayment",
    transaction_date: "2027-01-04",
    description: "VENMO PAYMENT FROM J KIM",
    amount: "-925.00",
    card: "Checking ••3756",
    account_kind: "bank",
    direction: "in",
  };
  const decision = decisionFor(decisions, next);
  assert.equal(decision.flow, "repayment");
  assert.equal(decision.repaymentFor, "Rent");
  assert.equal(decision.fromSeriesFlow, true);
  assert.equal(half.direction, "in");
  // A different Venmo credit at another amount is not covered.
  const other = { ...next, tx_id: "future-other", amount: "-45.00", transaction_date: "2027-01-15" };
  assert.equal(decisionFor(decisions, other).flow, "");
});

test("a repayment series outranks a merchant rule, and a charge outranks both", () => {
  const rows = sampleRows();
  const { decisions, half } = repaymentDecisions(rows);
  const credit = rows.find((row) => row.description === "VENMO PAYMENT FROM J KIM");
  // A merchant rule on Venmo, which would make every send and every credit the
  // same thing.
  let next = setMerchantDecision(decisions, "VENMO PAYMENT FROM J KIM", { hidden: true });
  assert.equal(decisionFor(next, credit).hidden, true, "the merchant rule hides it");
  // The series rule is already in place and outranks it.
  next = setSeriesDecision(next, half, { flow: "repayment", repaymentFor: "Rent" });
  assert.equal(decisionFor(next, credit).flow, "repayment");
  assert.equal(decisionFor(next, credit).repaymentFor, "Rent");
  // A one-off edit on this charge outranks the series.
  next = setTransactionDecision(next, credit, { flow: "income" });
  assert.equal(decisionFor(next, credit).flow, "income");
  assert.equal(decisionFor(next, credit).repaymentFor, "");
});

test("a repayment series rule survives the backup and can be taken back", () => {
  const rows = sampleRows();
  const { decisions, half } = repaymentDecisions(rows);
  const payload = JSON.parse(JSON.stringify(exportDecisions(decisions)));
  const back = importDecisions(payload).decisions;
  assert.equal(Object.keys(back.series).length, 1);
  const rule = back.series[half.id];
  assert.equal(rule.flow, "repayment");
  assert.equal(rule.repaymentFor, "Rent");
  assert.equal(rule.direction, "in");
  // Taking it back leaves the credit as income again.
  const cleared = removeDecision(back, "series", half.id);
  const credit = rows.find((row) => row.description === "VENMO PAYMENT FROM J KIM");
  assert.equal(decisionFor(cleared, credit).flow, "");
});

test("a repayment series is listed in Your changes with plain wording", () => {
  const rows = sampleRows();
  const { decisions, half } = repaymentDecisions(rows);
  const listed = listDecisions(decisions).find((row) => row.kind === "series");
  assert.ok(listed);
  assert.equal(listed.flow, "repayment");
  assert.equal(listed.repaymentFor, "Rent");
  assert.equal(listed.key, half.id);
});

/* ---------- the two directions never cross ---------- */

test("a rule for money out never answers for money in at the same payee", () => {
  const rows = sampleRows();
  // A rent rule, which is money out.
  const series = detectSeries(rows, { flowFor: (row) => flowForRow(buildFlowModel({ rows }), row) });
  const rent = series.find((entry) => entry.payeeKey === "CASH APP");
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  const credit = rows.find((row) => row.description === "VENMO PAYMENT FROM J KIM");
  // The Venmo credit is not covered by a Cash App rule, and neither is any
  // other incoming row by an outgoing rule on its own payee.
  assert.equal(decisionFor(decisions, credit).category, "");
  const split = rows.find((row) => row.description === "VENMO PAYMENT TO S PATEL");
  const outgoingRule = setSeriesDecision(
    emptyDecisions(),
    series.find((entry) => entry.payeeKey === "VENMO" && entry.direction !== "in"),
    { category: "Utilities" },
  );
  assert.equal(decisionFor(outgoingRule, split).category, "Utilities");
  assert.equal(decisionFor(outgoingRule, credit).category, "", "the credit is not the split");
});

/* ---------- the sheet and the list ---------- */

test("the repayment option is offered on money in, and not on money out", async () => {
  const { editSheetHtml } = await import("../js/decisions_view.js");
  const base = {
    categories: ["Rent", "Groceries"],
    decisions: emptyDecisions(),
    current: "",
    hidden: false,
    note: "",
    merchantCount: 3,
    scopeToMerchant: false,
  };
  const credit = editSheetHtml({
    ...base,
    row: {
      tx_id: "c1",
      description: "VENMO PAYMENT FROM J KIM",
      transaction_date: "2026-12-03",
      amount: "-925.00",
      picked: "",
    },
    incoming: true,
  });
  assert.match(credit, /data-pick-flow="repayment"/);
  assert.match(credit, /This is a repayment/);
  assert.match(credit, /Someone paying you back\. Subtracted from what it paid for\./);
  // A charge cannot be someone paying you back.
  const charge = editSheetHtml({
    ...base,
    row: {
      tx_id: "c2",
      description: "KROGER #118",
      transaction_date: "2026-12-05",
      amount: "90.45",
      picked: "",
    },
    incoming: false,
  });
  assert.ok(!charge.includes('data-pick-flow="repayment"'));
});

test("choosing repayment opens the picker for what it pays back", async () => {
  const { editSheetHtml } = await import("../js/decisions_view.js");
  const html = editSheetHtml({
    row: {
      tx_id: "c1",
      description: "VENMO PAYMENT FROM J KIM",
      transaction_date: "2026-12-03",
      amount: "-925.00",
      picked: "",
    },
    categories: ["Rent", "Groceries"],
    decisions: emptyDecisions(),
    current: "",
    hidden: false,
    note: "",
    merchantCount: 3,
    scopeToMerchant: false,
    incoming: true,
    decidedFlow: "repayment",
    repaymentFor: "Rent",
  });
  assert.match(html, /What it pays back/);
  assert.match(html, /data-pick-repayment="Rent"/);
  assert.match(html, /data-pick-repayment="Groceries"/);
  assert.match(html, /This money comes off Rent for the month it landed in\./);
  // One chip list, in the sheet's own scroll: no second scroll box.
  assert.equal(html.match(/class="cat-list"/g).length, 2, "the category list and the target list");
});

test("the picker says what happens before a target is chosen", async () => {
  const { repaymentTargetHtml } = await import("../js/decisions_view.js");
  const html = repaymentTargetHtml({ repaymentFor: "", categories: ["Rent"] });
  assert.match(html, /Pick what this pays back\. Until then it stays income\./);
});

test("the list marks a filed repayment with what it pays back", async () => {
  const { repeatingListHtml } = await import("../js/decisions_view.js");
  const { half, decisions } = repaymentDecisions();
  const html = repeatingListHtml({ series: [half], decisions, open: true });
  assert.match(html, /class="repeating-where filed">repayment for Rent</);
  assert.ok(!html.includes("Not filed yet"));
  assert.ok(!html.includes("Looks like"), "no hint once it is filed");
});

test("an unfiled incoming series says what it looks like", async () => {
  const { repeatingListHtml } = await import("../js/decisions_view.js");
  const { half } = repaymentDecisions();
  const suggestions = [{ series: half, bill: { payee: "Cash App" }, share: 2 }];
  const html = repeatingListHtml({
    series: [half],
    decisions: emptyDecisions(),
    open: true,
    suggestions,
  });
  assert.match(html, /Looks like half of Cash App/);
  assert.match(html, /Not filed yet/);
});

test("a repayment change reads as what it pays back, not as a category", async () => {
  const { changesListHtml } = await import("../js/decisions_view.js");
  const rows = sampleRows();
  const credit = rows.find((row) => row.description === "VENMO PAYMENT FROM J KIM");
  const decisions = setTransactionDecision(emptyDecisions(), credit, {
    flow: "repayment",
    repaymentFor: "Rent",
  });
  const html = changesListHtml({ rows: listDecisions(decisions), categories: ["Rent"], decisions });
  assert.match(html, /repayment for Rent/);
  assert.match(html, /Money back, subtracted from that category/);
});

test("a repayment series change names the payee and what it pays back", async () => {
  const { changesListHtml } = await import("../js/decisions_view.js");
  const { decisions } = repaymentDecisions();
  const html = changesListHtml({ rows: listDecisions(decisions), categories: ["Rent"], decisions });
  assert.match(html, /Venmo from J Kim, about \$925 around the 3rd/);
  assert.match(html, /repayment for Rent/);
  assert.match(html, /Money back every month, off that category/);
});

test("filing one charge as a repayment writes the flow and its target together", () => {
  // The bug this pins: writing the flow and then the target in two calls dropped
  // the flow in between, because a repayment with no target is not an answer —
  // so the charge silently stayed income.
  const rows = sampleRows();
  // The December credit, so the month it lands in is unambiguous.
  const credit = rows.find(
    (row) => row.description === "VENMO PAYMENT FROM J KIM" && row.transaction_date.startsWith("2026-12"),
  );
  const decisions = setTransactionDecision(emptyDecisions(), credit, {
    flow: "repayment",
    repaymentFor: "Rent",
  });
  assert.equal(decisions.tx[credit.tx_id].flow, "repayment");
  assert.equal(decisions.tx[credit.tx_id].repaymentFor, "Rent");
  // And it reduces Rent for its month, as a single charge rather than a rule.
  const loaded = loadedWith(rows, decisions);
  const rent = loaded.filter((row) => row.category === "Rent");
  const credits = rent.filter((row) => row.amount === -925);
  assert.equal(credits.length, 1, "one charge, one reduction");
  assert.equal(credits[0].month, "2026-12", "in its own month");
  assert.equal(rent.filter((row) => row.amount === 1850).length, 12, "the rest of the rent is untouched");
  // The month it landed in nets down; the others do not.
  const [categories, totals] = aggregate(loaded, { always: [] });
  assert.ok(categories.includes("Rent"));
  assert.ok(Math.abs(totals.Rent - (12 * 1850 - 925)) < 0.01, `Rent ${totals.Rent}`);
});
