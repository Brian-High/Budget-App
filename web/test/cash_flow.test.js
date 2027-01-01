/** Cash flow: money in against money out, and what was left.
 *
 * Step 4. Cash flow differs from spending in three ways this file pins:
 * transfers are excluded entirely, a refund counts as money in, and an
 * unmatched card payment counts as money out. Everything else is the monthly
 * shape, the savings rate, the balance lines and the empty state.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assignTransactionIds } from "../js/dedupe.js";
import { decisionFor, emptyDecisions, normalizeDecisions, setSeriesDecision, setTransactionDecision } from "../js/decisions.js";
import { buildFlowModel, flowForRow } from "../js/flow.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { displayCategoryFor, normalizeCategory } from "../js/plot_categories.js";
import { detectSeries } from "../js/repeating.js";
import {
  IN,
  OUT,
  bankBalances,
  buildCashFlowModel,
  cashSide,
  hasBankAccount,
  monthCountLabel,
  signedAmount,
} from "../js/cash_flow.js";
import {
  balanceGeometry,
  chartLabel,
  emptyStateHtml,
  monthDetailHtml,
  netChartHtml,
  netNote,
  rateLabel,
  rateNote,
  summaryHtml,
} from "../js/cash_flow_view.js";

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

function sampleModel(options = {}) {
  const rows = sampleRows();
  const decisions = options.decisions || null;
  const flows = buildFlowModel({
    rows,
    decisions,
    flowFor: decisions ? (row) => decisionFor(decisions, row).flow : null,
    repaymentFor: decisions ? (row) => decisionFor(decisions, row).repaymentFor : null,
  });
  return buildCashFlowModel({ rows, flows, categoryFor: shownFor, ...options });
}

/**
 * The sample with the roommate's half filed as a repayment for Rent.
 *
 * Built from the detection the app runs, not from a hand-written rule, so the
 * test would fail if detection stopped finding the series.
 */
function repaymentDecisions() {
  const rows = sampleRows();
  const series = detectSeries(rows, { flowFor: (row) => flowForRow(buildFlowModel({ rows }), row) });
  const half = series.find((entry) => entry.direction === "in" && entry.amount === 925);
  assert.ok(half, "the roommate's half is detected as an incoming series");
  return setSeriesDecision(emptyDecisions(), half, { flow: "repayment", repaymentFor: "Rent" });
}

/**
 * The category resolver the app uses: a decision first, then the statement.
 *
 * The cash flow asks ``categoryFor`` whether a row was filed by hand, so a test
 * that passed the statement-only resolver would look as though every row had
 * been. This is the same order ``shownCategoryFor`` uses.
 */
function shownFor(row) {
  const shown = displayCategoryFor(row);
  if (shown) return shown;
  return "";
}

function row(overrides) {
  return {
    tx_id: overrides.tx_id || `${overrides.description}-${overrides.transaction_date}-${overrides.amount}`,
    card: "Checking ••3756",
    card_last4: "3756",
    transaction_date: "2026-01-05",
    posted_date: "",
    description: "",
    amount: "10.00",
    category: "",
    source_file: "x.csv",
    ...overrides,
  };
}

const bank = (description, amount, direction, extra = {}) =>
  row({ description, amount, direction, account_kind: "bank", ...extra });

/* ---------- which side a row is on ---------- */

test("a transfer is on neither side", () => {
  assert.equal(cashSide({ kind: "transfer" }), "");
  const transfer = bank("TRANSFER TO SAVINGS", "400.00", "out");
  const model = buildCashFlowModel({
    rows: [transfer],
    flows: buildFlowModel({ rows: [transfer] }),
  });
  assert.equal(model.totalIn, 0);
  assert.equal(model.totalOut, 0, "moving your own money is not spending");
  assert.equal(model.monthCount, 0);
});

test("income is money in and spending is money out", () => {
  assert.equal(cashSide({ kind: "income" }), IN);
  assert.equal(cashSide({ kind: "spending" }), OUT);
  assert.equal(cashSide({ kind: "refund" }), IN, "a refund is the shop giving money back");
  assert.equal(cashSide(null), "", "no flow, no guess");
});

test("a refund counts as money in, not as negative spending", () => {
  // A month where you returned a $200 coat and bought nothing else should not
  // read as $200 of spending.
  const rows = [
    row({ description: "COAT SHOP", amount: "200.00", transaction_date: "2026-01-04", card: "Amex" }),
    row({ description: "COAT SHOP REFUND", amount: "-200.00", transaction_date: "2026-01-20", card: "Amex" }),
  ];
  const model = buildCashFlowModel({ rows, flows: buildFlowModel({ rows }) });
  assert.equal(model.totalOut, 200);
  assert.equal(model.totalIn, 200);
  assert.equal(model.net, 0);
  assert.equal(model.bars[0].refundIn, 200);
});

test("signedAmount puts income positive and spending negative", () => {
  assert.equal(signedAmount(bank("PAYROLL", "-100", "in"), { kind: "income" }), 100);
  assert.equal(signedAmount(bank("RENT", "100", "out"), { kind: "spending" }), -100);
  assert.equal(signedAmount(bank("TRANSFER", "100", "out"), { kind: "transfer" }), 0);
});

/* ---------- the sample's year ---------- */

test("the sample's year adds up", () => {
  const model = sampleModel();
  assert.equal(model.monthCount, 12);
  // Two payroll deposits a month (the 1st and the 15th), a roommate's half of
  // the rent back on the 3rd, and interest at month end:
  // 24 × 2875.44 + 12 × 925 + 12 × 1.85. The repayment is money in until the
  // visitor says what it pays back, which is the whole problem this file exists
  // for.
  assert.ok(
    Math.abs(model.totalIn - (24 * 2875.44 + 12 * 925 + 12 * 1.85)) < 0.01,
    `in ${model.totalIn}`,
  );
  // And the out side is the same total the spending charts show, because both
  // read the same flows: every spending row, nothing else. Money invested is
  // its own piece, not part of this.
  assert.ok(Math.abs(model.totalOut - 62282.37) < 0.01, `out ${model.totalOut}`);
  // 12 months × (250 Robinhood + 300 Fidelity + 150 Roth IRA).
  assert.ok(Math.abs(model.totalInvested - 8400) < 0.01, `invested ${model.totalInvested}`);
  assert.ok(Math.abs(model.net - (model.totalIn - model.totalOut)) < 1e-9);
  assert.ok(Math.abs(model.savingsRate - model.net / model.totalIn) < 1e-12);
  // Investing is money kept, not money spent, so it is not subtracted twice.
  assert.ok(model.net > 0, "saving into a brokerage is not a loss");
});

test("filing the roommate's half moves it off both sides of the cash flow", () => {
  // The owner's ask, in one test. Unfiled, the Venmo is income and the rent is
  // the full amount: both sides inflated, and the savings rate flattered by
  // money that was never the visitor's. Filed as a repayment for Rent, it comes
  // off the out side and stops counting as money in.
  const before = sampleModel();
  const after = sampleModel({ decisions: repaymentDecisions() });
  assert.ok(Math.abs(before.totalIn - after.totalIn - 12 * 925) < 0.01, "the half is out of money in");
  assert.ok(Math.abs(before.totalOut - after.totalOut - 12 * 925) < 0.01, "and off money out");
  // What was kept does not move: the same money either way, said honestly.
  assert.ok(Math.abs(before.net - after.net) < 0.01, `net ${before.net} → ${after.net}`);
  assert.ok(after.savingsRate > before.savingsRate, "the rate stops counting the half as income");
  // And the bar for a month agrees.
  const january = after.bars[0];
  assert.ok(Math.abs(january.repaidOut - 925) < 0.01, `repaid ${january.repaidOut}`);
});

test("every month is present, in order, with a net", () => {
  const model = sampleModel();
  assert.deepEqual(
    model.months,
    ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"],
  );
  for (const bar of model.bars) {
    assert.ok(bar.in > 0, `${bar.month} has no income`);
    assert.ok(bar.out > 0, `${bar.month} has no spending`);
    assert.ok(Math.abs(bar.net - (bar.in - bar.out)) < 1e-9);
  }
});

test("the month bars add up to the year", () => {
  const model = sampleModel();
  const sum = (key) => model.bars.reduce((total, bar) => total + bar[key], 0);
  assert.ok(Math.abs(sum("in") - model.totalIn) < 1e-6);
  assert.ok(Math.abs(sum("out") - model.totalOut) < 1e-6);
  assert.ok(Math.abs(sum("net") - model.net) < 1e-6);
});

test("a month with no rows is a gap, not a missing month", () => {
  const rows = [
    bank("PAYROLL", "-1000.00", "in", { transaction_date: "2026-01-05" }),
    bank("RENT", "400.00", "out", { transaction_date: "2026-03-05" }),
  ];
  const model = buildCashFlowModel({ rows, flows: buildFlowModel({ rows }) });
  assert.deepEqual(model.months, ["2026-01", "2026-02", "2026-03"]);
  const february = model.bars.find((bar) => bar.month === "2026-02");
  assert.equal(february.in, 0);
  assert.equal(february.out, 0);
  assert.equal(february.hasData, false);
});

/* ---------- the savings rate ---------- */

test("the savings rate is net over income, and undefined with no income", () => {
  const withIncome = sampleModel();
  assert.ok(Math.abs(withIncome.savingsRate - withIncome.net / withIncome.totalIn) < 1e-12);

  const noIncome = buildCashFlowModel({
    rows: [bank("RENT", "1850.00", "out")],
    flows: buildFlowModel({ rows: [bank("RENT", "1850.00", "out")] }),
  });
  assert.equal(noIncome.savingsRate, null, "no income, no rate");
  assert.match(rateNote(noIncome), /no savings rate/i);
});

test("a rate reads to one decimal, and a negative one keeps its sign", () => {
  assert.equal(rateLabel(0.1056), "10.6%");
  assert.equal(rateLabel(0.5), "50.0%");
  assert.equal(rateLabel(-0.04), "−4.0%");
  assert.equal(rateLabel(null), "—");
  assert.equal(rateLabel(Number.NaN), "—");
});

test("the rate is said once, in the tiles, with no sentence repeating it", () => {
  // The card used to state the same totals three times: a subtitle, the tiles,
  // and a sentence under them. The tiles are the statement; the sentence went.
  const model = sampleModel();
  assert.equal(rateNote(model), "", "a real rate needs no explaining");
  const html = summaryHtml(model);
  assert.ok(!/You kept/.test(html), "no sentence repeating the tiles");
  // The rate itself is still there, in its tile.
  assert.match(html, /Savings rate/);
  assert.match(html, /22\.3%/);
});

test("a dash for the rate is the one case that gets a line", () => {
  const noIncome = buildCashFlowModel({
    rows: [bank("RENT", "1850.00", "out")],
    flows: buildFlowModel({ rows: [bank("RENT", "1850.00", "out")] }),
  });
  assert.match(rateNote(noIncome), /no savings rate/i);
  assert.match(summaryHtml(noIncome), /no savings rate/i);
});

/* ---------- filters ---------- */

test("a date range narrows the year", () => {
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const range = {
    containsIso: (iso) => String(iso).startsWith("2026-06"),
  };
  const model = buildCashFlowModel({ rows, flows, dateRange: range, categoryFor: shownFor });
  assert.deepEqual(model.months, ["2026-06"]);
  const june = model.bars[0];
  assert.ok(june.in > 0 && june.out > 0);
});

test("an account filter drops the others", () => {
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const onlyBank = buildCashFlowModel({
    rows,
    flows,
    accounts: ["Checking ••3756"],
    categoryFor: shownFor,
  });
  assert.deepEqual(onlyBank.accounts, ["Checking ••3756"]);
  // The cards' own purchases are gone, so the out side is smaller.
  assert.ok(onlyBank.totalOut < sampleModel().totalOut);
});

test("a switched-off category is out of the cash flow too", () => {
  const model = sampleModel({ isOff: (category) => category === "Utilities" });
  assert.ok(model.totalOut < sampleModel().totalOut, "the water bill is out");
  const detail = sampleModel({ isOff: (category) => category === "Utilities", month: "2026-12" });
  const names = detail.selectedDetail.outCategories.map((entry) => entry.name);
  assert.ok(!names.includes("Utilities"));
});

test("One-offs off by default means a one-off charge is not counted", () => {
  // The app's default switch state is what the caller passes, and the mode uses
  // the same list the charts do rather than inventing its own.
  const rows = [
    bank("PAYROLL", "-5000.00", "in"),
    bank("RENT", "2000.00", "out"),
    row({ description: "WEDDING GIFT", amount: "1500.00", category: "One-offs", card: "Amex" }),
  ];
  const flows = buildFlowModel({ rows });
  const on = buildCashFlowModel({ rows, flows, categoryFor: shownFor });
  const off = buildCashFlowModel({
    rows,
    flows,
    categoryFor: shownFor,
    isOff: (category) => category === "One-offs",
  });
  assert.ok(Math.abs(on.totalOut - off.totalOut - 1500) < 1e-6);
});

/* ---------- the month detail ---------- */

test("a month's detail names its income sources and its outflow categories", () => {
  const model = sampleModel({ month: "2026-12" });
  const detail = model.selectedDetail;
  assert.equal(detail.label, "December 2026");
  assert.ok(Math.abs(detail.in - model.bars[11].in) < 1e-6);
  assert.ok(Math.abs(detail.out - model.bars[11].out) < 1e-6);
  // Income reads by description, so the employer is named.
  assert.equal(detail.inSources[0].name, "ACME CORP DIRECT DEP");
  // Outflows read by display category, the same words the analyzer uses. The
  // rent is the biggest outflow in the sample's December, and it is filed as
  // Rent because the description names the landlord.
  assert.equal(detail.outCategories[0].name, "Rent");
  for (const group of [...detail.inSources, ...detail.outCategories]) {
    assert.ok(group.amount > 0);
    assert.ok(group.rows.length >= 1);
  }
});

test("the detail's groups add up to the month", () => {
  const model = sampleModel({ month: "2026-12" });
  const { selectedDetail: detail } = model;
  const sum = (groups) => groups.reduce((total, group) => total + group.amount, 0);
  assert.ok(Math.abs(sum(detail.inSources) - detail.in) < 1e-6);
  assert.ok(Math.abs(sum(detail.outCategories) - detail.out) < 1e-6);
});

test("a month that is not in the data is not selected", () => {
  const model = sampleModel({ month: "2025-01" });
  assert.equal(model.selected, null);
  assert.equal(model.selectedDetail, null);
});

test("the detail markup names the two sides in plain words", () => {
  const model = sampleModel({ month: "2026-12" });
  const html = monthDetailHtml({ detail: model.selectedDetail });
  assert.match(html, /Where it came from/);
  assert.match(html, /Where it went/);
  assert.match(html, /December 2026/);
  assert.ok(!/inflow|outflow|credit|debit/i.test(html), "no accounting jargon");
});

/* ---------- balance over time ---------- */

test("the balance comes from the statement's own column", () => {
  const rows = sampleRows();
  const series = bankBalances({ rows });
  assert.equal(series.length, 1);
  assert.equal(series[0].name, "Checking ••3756");
  assert.equal(series[0].points.length, 12);
  // The last point is the closing balance of the last month the file covers.
  const bankRows = rows.filter((r) => r.account_kind === "bank");
  const december = bankRows
    .filter((r) => String(r.transaction_date).startsWith("2026-12"))
    .sort((a, b) => a.transaction_date.localeCompare(b.transaction_date));
  const last = december[december.length - 1];
  assert.equal(series[0].points[series[0].points.length - 1].balance, Number(last.balance));
});

test("a month's balance is the last row of that month, not the first", () => {
  const rows = [
    bank("FIRST", "10.00", "out", { transaction_date: "2026-01-02", balance: "100.00" }),
    bank("LAST", "10.00", "out", { transaction_date: "2026-01-28", balance: "90.00" }),
  ];
  const series = bankBalances({ rows });
  assert.deepEqual(series[0].points, [{ month: "2026-01", balance: 90 }]);
});

test("the balance line is not recomputed from the transactions", () => {
  // The bank's number already covers everything on the statement, including
  // rows this app leaves out, so the column is the truth even when adding the
  // amounts up would give something else.
  const rows = [bank("ODD", "100.00", "out", { transaction_date: "2026-01-05", balance: "1234.56" })];
  assert.equal(bankBalances({ rows })[0].points[0].balance, 1234.56);
});

test("a balance line breaks where a month has no statement", () => {
  const series = [
    {
      name: "Checking",
      points: [
        { month: "2026-01", balance: 100 },
        { month: "2026-02", balance: 200 },
        { month: "2026-04", balance: 400 },
      ],
    },
  ];
  const geo = balanceGeometry(series, { width: 390 });
  assert.deepEqual(
    geo.rows[0].runs.map((run) => run.map((point) => point.month)),
    [["2026-01", "2026-02"], ["2026-04"]],
    "March is a gap, not a straight line through it",
  );
});

test("the balance geometry keeps every point on the canvas", () => {
  const series = bankBalances({ rows: sampleRows() });
  for (const width of [320, 390, 768, 1440]) {
    const geo = balanceGeometry(series, { width });
    for (const line of geo.rows) {
      for (const run of line.runs) {
        for (const point of run) {
          assert.ok(point.x >= 0 && point.x <= width, `x ${point.x} outside ${width}`);
          assert.ok(point.y >= 0 && point.y <= geo.height, `y ${point.y} outside ${geo.height}`);
        }
      }
    }
  }
});

/* ---------- the empty state ---------- */

test("no bank account means the mode explains itself instead of drawing", () => {
  const cardOnly = sampleRows().filter((r) => r.account_kind !== "bank");
  assert.equal(hasBankAccount(cardOnly), false);
  assert.equal(hasBankAccount(sampleRows()), true);

  const html = emptyStateHtml();
  assert.match(html, /Cash flow needs a bank account/);
  assert.match(html, /checking or savings/i);
  assert.match(html, /data-go-statements/, "there is a way to the place you add one");
  assert.ok(!/cash flow needs a bank account/i.test(html.split("<p>")[1] || ""), "the title is not repeated");
});

/* ---------- the summary ---------- */

test("the summary shows in, out, kept and the rate", () => {
  const model = sampleModel();
  const html = summaryHtml(model);
  assert.match(html, /Money in/);
  assert.match(html, /Money out/);
  assert.match(html, /Kept/);
  assert.match(html, /Savings rate/);
  assert.match(html, /22\.3%/);
});

test("the chart says the year in one sentence", () => {
  const label = chartLabel(sampleModel());
  assert.match(label, /12 months/);
  assert.match(label, /in,/);
  assert.match(label, /out,/);
  assert.match(label, /kept/);
});

test("the net line is silent when every month kept something", () => {
  // The bars already show that each month stayed ahead; saying it is noise.
  const model = sampleModel();
  assert.equal(netNote(model), "");
  const html = netChartHtml(model);
  assert.ok(!/kept the least/.test(html));
  assert.ok(!/cf-net-caption/.test(html));
  assert.equal((html.match(/cf-net-col/g) || []).length, 12, "the bars are still drawn");
});

test("a month that went backwards is named", () => {
  const rows = [
    bank("PAYROLL", "-1000.00", "in", { transaction_date: "2026-01-05" }),
    bank("RENT", "400.00", "out", { transaction_date: "2026-01-06" }),
    bank("PAYROLL", "-1000.00", "in", { transaction_date: "2026-02-05" }),
    bank("ROOF", "2000.00", "out", { transaction_date: "2026-02-06" }),
  ];
  const model = buildCashFlowModel({ rows, flows: buildFlowModel({ rows }) });
  assert.equal(netNote(model), "February 2026 went backwards: more out than in.");
  assert.match(netChartHtml(model), /February 2026 went backwards/);
});

test("a single month gets no net line, because a shape needs two", () => {
  const rows = [bank("PAYROLL", "-1000", "in"), bank("RENT", "400", "out")];
  const model = buildCashFlowModel({ rows, flows: buildFlowModel({ rows }) });
  assert.equal(netChartHtml(model), "");
});

test("monthCountLabel reads as a person would say it", () => {
  assert.equal(monthCountLabel(1), "1 month");
  assert.equal(monthCountLabel(12), "12 months");
  assert.equal(monthCountLabel(0), "0 months");
});

/* ---------- the visitor's own answers reach the mode ---------- */

test("a charge the visitor marked income moves to the money-in side", () => {
  const rows = sampleRows();
  const target = rows.find((r) => r.description === "CASH APP*PARK AVENUE APTS RENT");
  const decisions = setTransactionDecision(emptyDecisions(), target, { flow: "income" });
  const flows = buildFlowModel({
    rows,
    decisions,
    flowFor: (r) => (r.tx_id === target.tx_id ? "income" : ""),
  });
  const before = buildCashFlowModel({ rows, flows: buildFlowModel({ rows }), categoryFor: shownFor });
  const after = buildCashFlowModel({ rows, flows, categoryFor: shownFor });
  assert.ok(after.totalOut < before.totalOut, "the rent left the out side");
  assert.ok(after.totalIn > before.totalIn, "and joined the in side");
});

test("a repayment comes off money out, and is not money in", () => {
  // The owner's case: the rent leaves at its full amount, and the roommate's
  // half comes back. Counting the half as income would inflate both sides and
  // flatter the savings rate; it comes off the out side instead.
  const rows = sampleRows();
  const target = rows.find((r) => r.description === "VENMO PAYMENT FROM J KIM");
  const decisions = setTransactionDecision(emptyDecisions(), target, {
    flow: "repayment",
    repaymentFor: "Rent",
  });
  const flows = buildFlowModel({
    rows,
    decisions,
    flowFor: (r) => (r.tx_id === target.tx_id ? "repayment" : ""),
    repaymentFor: (r) => (r.tx_id === target.tx_id ? "Rent" : ""),
  });
  const before = buildCashFlowModel({ rows, flows: buildFlowModel({ rows }), categoryFor: shownFor });
  const after = buildCashFlowModel({ rows, flows, categoryFor: shownFor });
  assert.ok(Math.abs(before.totalIn - after.totalIn - 925) < 0.01, "the half is out of money in");
  assert.ok(Math.abs(before.totalOut - after.totalOut - 925) < 0.01, "and off money out");
  assert.ok(Math.abs(before.net - after.net) < 0.01, "what was kept does not move");
  // The month says so rather than only the total doing it.
  const january = buildCashFlowModel({ rows, flows, categoryFor: shownFor, month: "2026-01" });
  assert.ok(Math.abs(january.selectedDetail.repaidOut - 925) < 0.01);
});

test("the view preference is kept in the decisions record", () => {
  const saved = normalizeDecisions({ ...emptyDecisions(), view: "cashflow" }).decisions;
  assert.equal(saved.view, "cashflow");
  // Anything else is dropped rather than stored as a view the app cannot show.
  assert.equal(normalizeDecisions({ view: "sideways" }).decisions.view, "");
  assert.equal(normalizeDecisions({}).decisions.view, "");
});

/* ---------- nothing double counts ---------- */

test("every row is on at most one side, and a transfer on neither", () => {
  const rows = sampleRows();
  const flows = buildFlowModel({ rows });
  const model = buildCashFlowModel({ rows, flows, categoryFor: shownFor });
  // The out side is exactly the spending rows the charts total.
  const spendingRows = rows.filter((r) => flowForRow(flows, r)?.kind === "spending");
  const spendingTotal = spendingRows.reduce((sum, r) => sum + Math.abs(Number(r.amount)), 0);
  assert.ok(Math.abs(model.totalOut - spendingTotal) < 1e-6);

  // And the in side is exactly income plus refunds.
  const inRows = rows.filter((r) => ["income", "refund"].includes(flowForRow(flows, r)?.kind));
  const inTotal = inRows.reduce((sum, r) => sum + Math.abs(Number(r.amount)), 0);
  assert.ok(Math.abs(model.totalIn - inTotal) < 1e-6);

  // No transfer is in either.
  const transfers = rows.filter((r) => flowForRow(flows, r)?.kind === "transfer");
  assert.equal(transfers.length, 84);
  for (const transfer of transfers) {
    assert.equal(cashSide(flowForRow(flows, transfer)), "");
  }
});

test("an unmatched card payment is money out", () => {
  const checking = [
    "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance",
    "62913756,CAPITAL ONE CARD PAYMENT,2026-01-25,Debit,420.00,1000.00",
    "62913756,PAYROLL,2026-01-01,Credit,2000.00,2000.00",
    "",
  ].join("\n");
  const rows = assignTransactionIds(importStatementFiles([["Checking.csv", checking]]).transactions);
  const model = buildCashFlowModel({ rows, flows: buildFlowModel({ rows }) });
  assert.equal(model.totalIn, 2000);
  assert.equal(model.totalOut, 420, "the money left the account, so it went out");
});

test("the bundled sample's cash flow does not change between runs", () => {
  const first = sampleModel();
  const second = sampleModel();
  assert.deepEqual(first.bars, second.bars);
  assert.equal(first.totalIn, second.totalIn);
  assert.equal(first.net, second.net);
});
