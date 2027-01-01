/** Investing: money moved into a brokerage is not spending.
 *
 * Four things this file pins, one per promise the category makes:
 *   - detection reads the words that mean a place to invest, and not the ones
 *     that only look like it ("FIDELITY" insurance, a withdrawal, a fee);
 *   - the switch starts off, and a charge in the category is out of every
 *     spending total, average and chart until it is turned on;
 *   - cash flow shows it as its own piece of money out, and counts it as kept,
 *     so the savings rate says what was saved rather than what was spent;
 *   - the sheet offers it, per charge and per merchant, and the answer persists
 *     through the decisions record and its backup file.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildAveragesChartModel, buildCategoryChartModel } from "../js/chart_models.js";
import {
  allCategoriesOn,
  defaultDisabledCategories,
  defaultOffCategories,
  disabledCategories,
  enableCategory,
  excludedLine,
  isCategoryOff,
} from "../js/category_toggles.js";
import { buildCashFlowModel, cashSide } from "../js/cash_flow.js";
import { assignTransactionIds } from "../js/dedupe.js";
import {
  DECIDABLE_FLOWS,
  emptyDecisions,
  exportDecisions,
  importDecisions,
  normalizeDecisions,
  setMerchantDecision,
  setTransactionDecision,
} from "../js/decisions.js";
import { editSheetHtml, flowChoicesHtml, sheetCategories } from "../js/decisions_view.js";
import { buildFlowModel, flowForRow, flowFromRow } from "../js/flow.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { investmentName, looksLikeInvestment } from "../js/investing.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { CATEGORY_COLORS, categoryColor } from "../js/palette.js";
import {
  CORE_CATEGORIES,
  INVESTING_CATEGORY,
  ONE_OFFS,
  aggregate,
  displayCategoryFor,
  isInvestingCategory,
  loadTransactions,
} from "../js/plot_categories.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const ALWAYS = [...CORE_CATEGORIES, ONE_OFFS];
const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv", "2026 Checking.csv"];

function sampleRows() {
  const files = SAMPLE_FILES.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  return assignTransactionIds(importStatementFiles(files).transactions);
}

/** One checking statement, with whatever rows a test needs. */
function checkingRows(entries) {
  const text = [
    "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance",
    ...entries.map(
      ([description, date, kind, amount]) => `62913756,${description},${date},${kind},${amount},1000.00`,
    ),
    "",
  ].join("\n");
  return assignTransactionIds(importStatementFiles([["Checking.csv", text]]).transactions);
}

const bank = (description, amount, extra = {}) => ({
  tx_id: `${description}-${amount}`,
  card: "Checking ••3756",
  transaction_date: "2026-03-05",
  description,
  amount: String(amount),
  direction: Number(amount) > 0 ? "out" : "in",
  account_kind: "bank",
  category: "",
  ...extra,
});

/* ---------- what the words mean ---------- */

test("a brokerage, a robo account or a retirement contribution is investing", () => {
  for (const line of [
    "ROBINHOOD SECURITIES",
    "FIDELITY INVESTMENTS",
    "VANGUARD BUY",
    "CHARLES SCHWAB BROKERAGE",
    "E*TRADE TRANSFER",
    "WEBULL",
    "BETTERMENT",
    "WEALTHFRONT",
    "ACORNS INVEST",
    "STASH TRANSFER",
    "M1 FINANCE",
    "COINBASE",
    "MERRILL LYNCH",
    "TD AMERITRADE",
    "BROKERAGE TRANSFER",
    "ROTH IRA CONTRIBUTION",
    "401K CONTRIBUTION",
    "TRADITIONAL IRA DEPOSIT",
    "INVESTMENT ACCOUNT",
  ]) {
    // A line that names a place to invest and reads like money into it counts
    // without the caller having to say which way the money went.
    assert.equal(looksLikeInvestment(line, { direction: "out" }), true, line);
  }
  // And the ones that name a place on their own count even without a direction.
  for (const line of [
    "ROBINHOOD SECURITIES",
    "FIDELITY INVESTMENTS",
    "VANGUARD BUY",
    "CHARLES SCHWAB BROKERAGE",
    "E*TRADE TRANSFER",
    "WEBULL",
    "BETTERMENT",
    "WEALTHFRONT",
    "ACORNS INVEST",
    "STASH TRANSFER",
    "M1 FINANCE",
    "COINBASE",
    "MERRILL LYNCH",
    "TD AMERITRADE",
    "BROKERAGE TRANSFER",
    "ROTH IRA CONTRIBUTION",
    "401K CONTRIBUTION",
    "TRADITIONAL IRA DEPOSIT",
  ]) {
    assert.equal(looksLikeInvestment(line), true, line);
  }
});

test("the big firms count, in the wording a bank is likely to use", () => {
  // The owner's ask: any outflow naming one of these is investing, without
  // having to guess which word the bank chose this month.
  for (const line of [
    "ROBINHOOD",
    "ROBINHOOD DEBITS",
    "Robinhood Funding",
    "ROBINHOOD SECURITIES LLC",
    "FIDELITY",
    "FIDELITY ACCOUNT",
    "FIDELITY INVESTMENTS",
    "FIDELITY BROKERAGE SERVICES",
    "VANGUARD",
    "VANGUARD BUY INVESTMENT",
    "CHARLES SCHWAB",
    "SCHWAB BROKERAGE MONEYLINK",
    "E*TRADE",
    "ETRADE SECURITIES",
    "MORGAN STANLEY",
    "TD AMERITRADE",
    "MERRILL",
    "MERRILL EDGE",
    "INTERACTIVE BROKERS",
    "IBKR",
    "WEBULL",
    "PUBLIC.COM",
    "SOFI INVEST",
    "ALLY INVEST",
    "WEALTHFRONT",
    "BETTERMENT",
    "ACORNS INVEST",
    "STASH TRANSFER",
    "M1 FINANCE",
    "COINBASE",
    "KRAKEN",
    "GEMINI",
    "CRYPTO.COM",
    "FUNDRISE",
    "EMPOWER",
    "T. ROWE PRICE",
    "EDWARD JONES",
    "JPMORGAN SELF-DIRECTED",
  ]) {
    assert.equal(looksLikeInvestment(line, { direction: "out" }), true, line);
  }
});

test("a Capital One 360 'Withdrawal to ROBINHOOD' is a contribution, not a withdrawal", () => {
  // The bank's own word for money leaving checking is "Withdrawal", which at a
  // broker would mean the opposite. The direction comes from the Type column,
  // so the description's word cannot veto a real contribution.
  for (const line of [
    "Withdrawal to ROBINHOOD",
    "WITHDRAWAL TO ROBINHOOD SECURITIES",
    "Withdrawal to Fidelity",
    "Withdrawal to VANGUARD",
    "WITHDRAWAL TO CHARLES SCHWAB",
    "Deposit to ROBINHOOD",
  ]) {
    assert.equal(looksLikeInvestment(line, { direction: "out" }), true, line);
  }
  // The same line arriving instead of leaving is money coming back.
  assert.equal(looksLikeInvestment("Withdrawal to ROBINHOOD", { direction: "in" }), false);
  // And a card purchase at a payment app is spending, whatever its name.
  assert.equal(looksLikeInvestment("Debit Card Purchase - Cash App Cash App Ca", { direction: "out" }), false);
});

test("an insurance premium at a firm that also sells insurance is not investing", () => {
  // The false positive the owner named: "Fidelity" is an insurer and a title
  // company, so the name alone is not enough.
  assert.equal(looksLikeInvestment("FIDELITY INSURANCE PREMIUM"), false);
  assert.equal(looksLikeInvestment("FIDELITY LIFE INSURANCE"), false);
  assert.equal(looksLikeInvestment("FIDELITY TITLE COMPANY"), false);
  // With a transfer reading it is a contribution again.
  assert.equal(looksLikeInvestment("FIDELITY INVESTMENTS TRANSFER"), true);
  assert.equal(looksLikeInvestment("FIDELITY ACH CONTRIBUTION"), true);
});

test("money coming back out of a brokerage is not a contribution", () => {
  for (const line of [
    "VANGUARD SELL",
    "SCHWAB DIVIDEND",
    "FIDELITY INVESTMENTS SALE",
    "COINBASE REDEMPTION",
  ]) {
    assert.equal(looksLikeInvestment(line), false, line);
    assert.equal(looksLikeInvestment(line, { direction: "out" }), false, line);
  }
  // A bank's "withdrawal" is money leaving checking, so it is a contribution
  // when the description names a firm — but not when it names a sale.
  assert.equal(looksLikeInvestment("ROBINHOOD WITHDRAWAL", { direction: "out" }), true);
  assert.equal(looksLikeInvestment("ROBINHOOD WITHDRAWAL"), true);
  assert.equal(looksLikeInvestment("COINBASE WITHDRAWAL", { direction: "in" }), false);
  // And a broker's fee is a cost, not money invested.
  assert.equal(looksLikeInvestment("FIDELITY BROKERAGE FEE"), false);
  assert.equal(looksLikeInvestment("SCHWAB COMMISSION"), false);
});

test("an ordinary bill is never investing, however it is worded", () => {
  for (const line of [
    "RENT PAYMENT PARK AVENUE APTS",
    "CITY WATER UTILITY",
    "VERIZON WIRELESS",
    "KROGER #118",
    "AMEX EPAYMENT",
    "THE STASH HOTEL",
    "MERRILL STREET CAFE",
    "STASHHOUSE HOTEL",
  ]) {
    assert.equal(looksLikeInvestment(line), false, line);
  }
  assert.equal(looksLikeInvestment(""), false);
  assert.equal(looksLikeInvestment(null), false);
});

test("the brokerage is named, for a caption", () => {
  assert.equal(investmentName("ROBINHOOD SECURITIES"), "Robinhood");
  assert.equal(investmentName("FIDELITY INVESTMENTS"), "Fidelity Investments");
  assert.equal(investmentName("ROTH IRA CONTRIBUTION"), "");
});

/* ---------- what a row is ---------- */

test("a bank debit to a brokerage is investing, and one from it is income", () => {
  assert.equal(flowFromRow(bank("ROBINHOOD SECURITIES", 250)).kind, "investing");
  assert.equal(flowFromRow(bank("FIDELITY INVESTMENTS", 300)).kind, "investing");
  assert.equal(flowFromRow(bank("ROTH IRA CONTRIBUTION", 150)).kind, "investing");
  // Money arriving from a broker is a withdrawal: money coming back.
  assert.equal(flowFromRow(bank("ROBINHOOD SECURITIES", -250)).kind, "income");
  // And an ordinary bill is still spending.
  assert.equal(flowFromRow(bank("RENT PAYMENT PARK AVENUE APTS", 1850)).kind, "spending");
});

test("the sample's brokerage contributions are detected, not guessed at", () => {
  const rows = sampleRows();
  const model = buildFlowModel({ rows });
  const invested = rows.filter((row) => flowForRow(model, row)?.kind === "investing");
  // Three a month for twelve months: Robinhood, Fidelity and a Roth IRA.
  assert.equal(invested.length, 36);
  assert.equal(model.counts.investing, 36);
  const descriptions = new Set(invested.map((row) => row.description));
  assert.deepEqual(
    [...descriptions].sort(),
    ["FIDELITY INVESTMENTS", "ROBINHOOD SECURITIES", "ROTH IRA CONTRIBUTION"],
  );
  // None of them is a card payment, a transfer or income.
  for (const row of invested) {
    assert.equal(row.account_kind, "bank");
    assert.equal(Number(row.amount) > 0, true, "every one is money leaving the account");
  }
});

/* ---------- a real Capital One 360 export ---------- */

/**
 * The owner's own statement layout, through the real importer.
 *
 * Capital One 360 writes "Withdrawal to ROBINHOOD" for money leaving checking,
 * which is the word that made the first version of this miss every Robinhood
 * contribution. The Type column is what decides, and this test reads the rows
 * the app would actually build.
 */
const CAPITAL_ONE_360 = [
  "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance",
  "3756,Withdrawal to ROBINHOOD,2026-01-03,Debit,250.00,4750.00",
  "3756,Robinhood Funding,2026-02-03,Debit,250.00,4500.00",
  "3756,ROBINHOOD DEBITS,2026-03-03,Debit,250.00,4250.00",
  "3756,Withdrawal to Fidelity,2026-01-14,Debit,300.00,4450.00",
  "3756,FIDELITY INVESTMENTS,2026-02-14,Debit,300.00,4150.00",
  "3756,VANGUARD BUY INVESTMENT,2026-01-20,Debit,150.00,4300.00",
  "3756,SCHWAB BROKERAGE MONEYLINK,2026-02-20,Debit,150.00,4000.00",
  "3756,Withdrawal to ROBINHOOD,2026-03-25,Credit,100.00,4100.00",
  "3756,Debit Card Purchase - Cash App Cash App Ca,2026-03-04,Debit,18.00,3982.00",
  "3756,FIDELITY INSURANCE PREMIUM,2026-03-05,Debit,180.00,3802.00",
  "3756,RENT PAYMENT PARK AVENUE APTS,2026-03-02,Debit,1850.00,1952.00",
  "3756,ACME CORP DIRECT DEP,2026-03-01,Credit,2875.44,3802.44",
  "",
].join("\n");

function capitalOneRows() {
  return assignTransactionIds(
    importStatementFiles([["3756_Checking.csv", CAPITAL_ONE_360]]).transactions,
  );
}

test("a Capital One 360 statement's contributions are investing, from the Type column", () => {
  const rows = capitalOneRows();
  const model = buildFlowModel({ rows });
  // Keyed by description and direction: the statement has the same wording on
  // both a debit and a credit, and the two mean opposite things.
  const find = (description, direction = "out") =>
    rows.find((row) => row.description === description && row.direction === direction);

  for (const description of [
    "Withdrawal to ROBINHOOD",
    "Robinhood Funding",
    "ROBINHOOD DEBITS",
    "Withdrawal to Fidelity",
    "FIDELITY INVESTMENTS",
    "VANGUARD BUY INVESTMENT",
    "SCHWAB BROKERAGE MONEYLINK",
  ]) {
    const row = find(description);
    assert.ok(row, `${description} is in the statement`);
    assert.equal(flowForRow(model, row)?.kind, "investing", description);
  }

  // The money coming back is not a contribution, even though it is worded the
  // same way: the Type column says Credit.
  const back = find("Withdrawal to ROBINHOOD", "in");
  assert.ok(back, "the credit row is in the statement");
  assert.notEqual(flowForRow(model, back)?.kind, "investing");

  // A card purchase at Cash App is spending, and an insurance premium at a firm
  // that also sells insurance is a bill.
  assert.equal(flowForRow(model, find("Debit Card Purchase - Cash App Cash App Ca"))?.kind, "spending");
  assert.equal(flowForRow(model, find("FIDELITY INSURANCE PREMIUM"))?.kind, "spending");
  assert.equal(flowForRow(model, find("RENT PAYMENT PARK AVENUE APTS"))?.kind, "spending");
});

test("the statement's contributions reach the cash flow as Invested", () => {
  const rows = capitalOneRows();
  const flows = buildFlowModel({ rows });
  const model = buildCashFlowModel({
    rows,
    flows,
    categoryFor: displayCategoryFor,
    isOff: (category) => defaultDisabledCategories().has(category),
    month: "2026-01",
  });
  // January: Robinhood 250, Fidelity 300 and Vanguard 150.
  assert.equal(Math.round(model.selectedDetail.invested), 700);
  // The year: January's 700 plus February's Robinhood 250, Fidelity 300 and
  // Schwab 150, plus March's Robinhood 250.
  assert.equal(Math.round(model.totalInvested), 1650);
  // And the spending is the rent, the Cash App purchase and the premium — not
  // the contributions, and not the 100 that came back.
  assert.equal(Math.round(model.totalOut), 1850 + 18 + 180);
  assert.equal(Math.round(model.totalIn), 2875 + 100);
});

/* ---------- the switch ---------- */

test("Investing starts off, beside One-offs", () => {
  assert.equal(isInvestingCategory("Investing"), true);
  assert.equal(isInvestingCategory("investing"), false);
  assert.deepEqual(defaultOffCategories(), [ONE_OFFS, INVESTING_CATEGORY]);
  assert.equal(defaultDisabledCategories().has(INVESTING_CATEGORY), true);
  assert.equal(excludedLine(defaultDisabledCategories()), "Excluding Investing, One-offs");
});

test("Investing off means out of the totals, the analyzer, the averages and the cards", () => {
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const off = loadTransactions({ rows, useMerchantRules: true, flows, disabled: defaultDisabledCategories() });
  const on = loadTransactions({
    rows,
    useMerchantRules: true,
    flows,
    disabled: disabledCategories(allCategoriesOn()),
  });

  // The charges are still there either way: a switch is a view, not a deletion.
  assert.equal(off.length, on.length);
  assert.equal(off.filter((row) => row.categoryOff).length, 36);
  assert.equal(on.filter((row) => row.categoryOff).length, 0);
  // And they are filed under Investing, which is what the sheet and the
  // switches read.
  const invested = off.filter((row) => row.category === INVESTING_CATEGORY);
  assert.equal(invested.length, 36);
  assert.ok(invested.every((row) => row.categoryOff));

  const [catsOff, totalsOff, monthsOff, monthlyOff] = aggregate(off, { always: ALWAYS });
  const [catsOn, totalsOn] = aggregate(on, { always: ALWAYS });
  const sum = (totals) => Object.values(totals).reduce((total, value) => total + value, 0);
  assert.equal(Math.round(sum(totalsOn) - sum(totalsOff)), 8400, "the 36 contributions");
  assert.ok(!catsOff.includes(INVESTING_CATEGORY), "no series for a category with nothing in it");
  assert.ok(catsOn.includes(INVESTING_CATEGORY));
  assert.equal(totalsOn[INVESTING_CATEGORY], 8400);

  // The analyzer's month total and average move with the switch.
  const modelOff = buildSpendAnalyzerModel({ rows: off, month: "2026-12", today: "2026-12-31" });
  const modelOn = buildSpendAnalyzerModel({ rows: on, month: "2026-12", today: "2026-12-31" });
  assert.equal(Math.round(modelOn.monthTotal - modelOff.monthTotal), 700, "December's three");
  assert.ok(modelOn.average.average > modelOff.average.average);
  assert.ok(!modelOff.breakdown.some((row) => row.name === INVESTING_CATEGORY));
  assert.ok(modelOn.breakdown.some((row) => row.name === INVESTING_CATEGORY));

  // And the Averages tab.
  const averagesOff = buildAveragesChartModel(catsOff, totalsOff, monthsOff, monthlyOff, {
    topN: 8,
    always: ALWAYS,
    today: "2026-12-31",
  });
  const averagesOn = buildAveragesChartModel(catsOn, totalsOn, monthsOff, monthlyOff, {
    topN: 8,
    always: ALWAYS,
    today: "2026-12-31",
  });
  assert.equal(Math.round((averagesOn.grandAvg - averagesOff.grandAvg) * 12), 8400);
});

test("Investing switched on counts everywhere like any other category", () => {
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const loaded = loadTransactions({
    rows,
    useMerchantRules: true,
    flows,
    disabled: disabledCategories(enableCategory({ off: [], on: [] }, INVESTING_CATEGORY)),
  });
  assert.ok(loaded.every((row) => row.categoryOff === false));
  const [categories, totals, months, monthly] = aggregate(loaded, { always: ALWAYS });
  const model = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
  });
  assert.ok(model.plotCats.includes(INVESTING_CATEGORY));
  assert.equal(model.colors[INVESTING_CATEGORY], CATEGORY_COLORS[INVESTING_CATEGORY]);
  assert.equal(categoryColor(INVESTING_CATEGORY), CATEGORY_COLORS[INVESTING_CATEGORY]);
});

test("the switch round-trips through the backup file", () => {
  const decisions = normalizeDecisions({
    ...emptyDecisions(),
    categories: { off: [], on: [INVESTING_CATEGORY] },
  }).decisions;
  const payload = JSON.parse(JSON.stringify(exportDecisions(decisions)));
  const back = importDecisions(payload);
  assert.equal(back.ok, true);
  assert.equal(disabledCategories(back.decisions.categories).has(INVESTING_CATEGORY), false);
  assert.equal(isCategoryOff(disabledCategories({ off: [], on: [] }), INVESTING_CATEGORY), true);
});

/* ---------- cash flow ---------- */

test("investing is its own piece of money out, not part of the spending", () => {
  assert.equal(cashSide({ kind: "investing" }), "invested");
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const model = buildCashFlowModel({
    rows,
    flows,
    categoryFor: displayCategoryFor,
    isOff: (category) => defaultDisabledCategories().has(category),
  });
  assert.equal(Math.round(model.totalInvested), 8400);
  // The out side is exactly the spending rows, so investing is not in it.
  const spending = rows
    .filter((row) => flowForRow(flows, row)?.kind === "spending")
    .reduce((sum, row) => sum + Math.abs(Number(row.amount)), 0);
  assert.ok(Math.abs(model.totalOut - spending) < 1e-6);
});

test("investing counts as money kept, so the savings rate says what was saved", () => {
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const model = buildCashFlowModel({
    rows,
    flows,
    categoryFor: displayCategoryFor,
    isOff: (category) => defaultDisabledCategories().has(category),
  });
  // Kept is in less spending. The money invested is still the visitor's, so it
  // is not subtracted: if it were, the rate would fall by exactly its share.
  assert.ok(Math.abs(model.net - (model.totalIn - model.totalOut)) < 1e-6);
  assert.ok(model.savingsRate > 0);
  const asSpent = buildCashFlowModel({
    rows,
    flows,
    categoryFor: displayCategoryFor,
    isOff: (category) => defaultDisabledCategories().has(category),
    investingInSpending: true,
  });
  assert.ok(Math.abs(asSpent.net - (model.net - model.totalInvested)) < 1e-6);
  assert.ok(asSpent.savingsRate < model.savingsRate);
  // With the switch on it is money out, and no longer its own piece.
  assert.equal(asSpent.totalInvested, 0);
  assert.ok(Math.abs(asSpent.totalOut - (model.totalOut + model.totalInvested)) < 1e-6);
});

test("a month's detail names the brokerages, in their own group", () => {
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const model = buildCashFlowModel({
    rows,
    flows,
    categoryFor: displayCategoryFor,
    isOff: (category) => defaultDisabledCategories().has(category),
    month: "2026-12",
  });
  const detail = model.selectedDetail;
  assert.equal(Math.round(detail.invested), 700);
  assert.deepEqual(
    detail.investedGroups.map((group) => [group.name, group.amount]),
    [
      ["FIDELITY INVESTMENTS", 300],
      ["ROBINHOOD SECURITIES", 250],
      ["ROTH IRA CONTRIBUTION", 150],
    ],
  );
  // And none of it is in the month's spending groups.
  const names = detail.outCategories.map((group) => group.name);
  assert.ok(!names.includes(INVESTING_CATEGORY));
});

/* ---------- the sheet ---------- */

test("the sheet offers Investing as a category and as a flow", () => {
  assert.ok(DECIDABLE_FLOWS.includes("investing"));
  const offered = sheetCategories(["Groceries", INVESTING_CATEGORY], emptyDecisions(), "");
  assert.ok(offered.includes(INVESTING_CATEGORY));
  const flows = flowChoicesHtml({ flow: "", decidedFlow: "" });
  assert.match(flows, /data-pick-flow="investing"/);
  assert.match(flows, /This is investing/);
  assert.match(flows, /counted as kept/, "the sheet says why, in plain words");
});

test("a charge filed as Investing is Investing wherever it is read", () => {
  // The category is the visitor's answer, so it outranks the bank's wording and
  // the flow's guess: the cash flow reads it to know the money was invested.
  const row = bank("SOMETHING NEW", 500, { category: INVESTING_CATEGORY });
  assert.equal(displayCategoryFor(row), INVESTING_CATEGORY);

  const rows = [row, bank("ACME CORP DIRECT DEP", -2000, { transaction_date: "2026-03-01" })];
  const flows = buildFlowModel({ rows });
  const model = buildCashFlowModel({ rows, flows, categoryFor: displayCategoryFor });
  assert.equal(model.totalInvested, 500);
  assert.equal(model.totalOut, 0, "filing it as Investing takes it out of the spending");
  assert.equal(model.net, 2000);
});

test("a per-charge decision to invest reaches the cash flow", () => {
  const rows = sampleRows();
  const target = rows.find((row) => row.description === "RENT PAYMENT PARK AVENUE APTS");
  const decisions = setTransactionDecision(emptyDecisions(), target, { category: INVESTING_CATEGORY });
  const flows = buildFlowModel({ rows });
  const categoryFor = (row) =>
    row.tx_id === target.tx_id ? INVESTING_CATEGORY : displayCategoryFor(row);
  const model = buildCashFlowModel({ rows, flows, categoryFor });
  assert.equal(model.totalInvested, 8400 + 1850);
  assert.ok(Math.abs(model.totalOut - (61742.37 - 1850)) < 0.01);
  assert.equal(decisions.tx[target.tx_id].category, INVESTING_CATEGORY);
});

test("a manual spending category wins over the detection", () => {
  // The owner's ask: re-run detection on stored rows, but never override the
  // visitor's own answer. A charge filed as Groceries is spending, even though
  // its description names a brokerage.
  const rows = capitalOneRows();
  const flows = buildFlowModel({ rows });
  const robinhood = rows.find(
    (row) => row.description === "Withdrawal to ROBINHOOD" && row.direction === "out",
  );
  const filed = (row) =>
    row.tx_id === robinhood.tx_id ? "Groceries" : displayCategoryFor(row);

  const detected = buildCashFlowModel({ rows, flows, categoryFor: displayCategoryFor });
  const decided = buildCashFlowModel({ rows, flows, categoryFor: filed });
  assert.equal(Math.round(detected.totalInvested), 1650);
  assert.equal(Math.round(decided.totalInvested), 1650 - 250, "the filed one is not invested");
  assert.equal(Math.round(decided.totalOut), detected.totalOut + 250, "it is spending instead");

  // A flow decision is the same promise in the other direction: "this is a
  // transfer" takes a detected contribution out of Invested altogether.
  const asTransfer = buildFlowModel({
    rows,
    flowFor: (row) => (row.tx_id === robinhood.tx_id ? "transfer" : ""),
  });
  const moved = buildCashFlowModel({ rows, flows: asTransfer, categoryFor: displayCategoryFor });
  assert.equal(Math.round(moved.totalInvested), 1650 - 250);
  assert.equal(Math.round(moved.totalOut), detected.totalOut, "a transfer is neither");
});

test("a merchant-wide decision files every charge from it, and persists", () => {  const rows = sampleRows();
  const target = rows.find((row) => row.description === "ROBINHOOD SECURITIES");
  let decisions = setMerchantDecision(emptyDecisions(), target.description, {
    category: INVESTING_CATEGORY,
  });
  const key = decisions.merchant && Object.keys(decisions.merchant)[0];
  assert.equal(decisions.merchant[key].category, INVESTING_CATEGORY);

  // Through the backup file, the answer survives.
  decisions = importDecisions(JSON.parse(JSON.stringify(exportDecisions(decisions)))).decisions;
  assert.equal(decisions.merchant[key].category, INVESTING_CATEGORY);

  // And it is the category the charts read for every Robinhood row.
  const flows = buildFlowModel({ rows, decisions });
  const loaded = loadTransactions({
    rows,
    flows,
    decisions,
    useMerchantRules: true,
    disabled: defaultDisabledCategories(),
  });
  const robinhood = loaded.filter((row) => row.description === "ROBINHOOD SECURITIES");
  assert.equal(robinhood.length, 12);
  assert.ok(robinhood.every((row) => row.category === INVESTING_CATEGORY));
});

test("the sheet renders Investing, picked and current, without a bank label", () => {
  const html = editSheetHtml({
    row: {
      tx_id: "t1",
      description: "ROBINHOOD SECURITIES",
      transaction_date: "2026-12-03",
      amount: "250.00",
      card: "Checking ••••3756",
      picked: INVESTING_CATEGORY,
    },
    categories: [ONE_OFFS, INVESTING_CATEGORY, "Groceries"],
    decisions: emptyDecisions(),
    current: INVESTING_CATEGORY,
    hidden: false,
    note: "",
    merchantCount: 12,
    scopeToMerchant: false,
    flow: "investing",
    decidedFlow: "",
  });
  assert.match(html, /data-pick-category="Investing"/);
  assert.match(html, /class="cat-opt current picked"/);
  assert.match(html, /As imported, this is investing\./);
});

test("a flow the visitor set is in the backup, and a bad one is dropped", () => {
  const row = bank("ROBINHOOD SECURITIES", 250);
  const decisions = setTransactionDecision(emptyDecisions(), row, { flow: "investing" });
  assert.equal(decisions.tx[row.tx_id].flow, "investing");
  const back = importDecisions(JSON.parse(JSON.stringify(exportDecisions(decisions)))).decisions;
  assert.equal(back.tx[row.tx_id].flow, "investing");
  // Anything outside the five is dropped rather than stored as a flow the app
  // cannot show.
  const junk = normalizeDecisions({ tx: { x: { flow: "saving" } } }).decisions;
  assert.equal(junk.tx.x, undefined);
});
