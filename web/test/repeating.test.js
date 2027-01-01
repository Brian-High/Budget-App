/** Repeating payments: detection, the rule it saves, and what the rule wins. */

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import {
  BIWEEKLY,
  DAY_WINDOW,
  INCOMING,
  OUTGOING,
  detectSeries,
  dayLabel,
  dayMatches,
  dayOffset,
  isWorthShowing,
  listSeries,
  merchantKey,
  merchantName,
  repaymentSuggestions,
  savedRuleId,
  seriesForRow,
  seriesLine,
  seriesRuleFor,
  seriesRuleFrom,
  seriesWhen,
} from "../js/repeating.js";
import {
  countDecisions,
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
import { loadTransactions } from "../js/plot_categories.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

/* ---------- helpers ---------- */

/** A charge on the 2nd of every month in 2026, at the same amount. */
function monthly(description, amount, { day = 2, months = 12, start = 1 } = {}) {
  const rows = [];
  for (let month = start; month < start + months; month += 1) {
    rows.push({
      transaction_date: `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      description,
      amount: String(amount),
      card: "Checking",
      account_kind: "bank",
      direction: "out",
    });
  }
  return rows;
}

function numbered(rows) {
  return assignTransactionIds(rows);
}

function detect(rows) {
  return detectSeries(rows);
}

function sampleRows() {
  const dir = new URL("../sample/", import.meta.url);
  const files = readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".csv"))
    .sort()
    .map((name) => [name, readFileSync(new URL(name, dir), "utf8")]);
  const rows = assignTransactionIds(importStatementFiles(files).transactions);
  const flows = buildFlowModel({ rows });
  return { rows, flows };
}

/* ---------- the payee ---------- */

test("a wallet is one payee however the bank words the send", () => {
  // This is the whole point: "every charge from Venmo" has to mean every Venmo
  // send, or the rent series has nothing to be narrower than.
  for (const text of [
    "VENMO PAYMENT TO MARCUS L",
    "VENMO PAYMENT TO R ELLISON",
    "Venmo *Sam Patel",
    "VENMO PAYMENT 8812",
  ]) {
    assert.equal(merchantKey(text), "VENMO", text);
  }
  assert.equal(merchantKey("ZELLE TO LANDLORD"), "ZELLE");
  assert.equal(merchantKey("CASH APP*COFFEE"), "CASH APP");
  // A merchant whose name merely starts with those letters is not the wallet.
  assert.notEqual(merchantKey("VENMORE STUDIO"), "VENMO");
});

test("the merchant key is the same one the decisions module uses", async () => {
  const decisionsModule = await import("../js/decisions.js");
  for (const text of ["WHOLEFDS MKT 102", "AMZN Mktp US*2H4KL9", "VENMO PAYMENT TO MARCUS L"]) {
    assert.equal(decisionsModule.merchantKey(text), merchantKey(text), text);
  }
});

/* ---------- detection ---------- */

test("a payment that comes back every month at the same amount is a series", () => {
  const series = detect(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  assert.equal(series.length, 1);
  const [rent] = series;
  assert.equal(rent.payeeKey, "VENMO");
  assert.equal(rent.cadence, "monthly");
  assert.equal(rent.amount, 1850);
  assert.equal(rent.day, 2);
  assert.equal(rent.count, 12);
  assert.equal(rent.months, 12);
  assert.equal(rent.first, "2026-01-02");
  assert.equal(rent.last, "2026-12-02");
  assert.equal(seriesWhen(rent), "about $1,850 · around the 2nd · 12 payments");
  assert.equal(seriesLine(rent), "Venmo · about $1,850 · around the 2nd · 12 payments");
});

test("two series from one payee stay two series", () => {
  // The case the owner named: rent on the 1st at $1,200 and a utilities split
  // on the 15th at $45. One payee, two payments, two answers.
  const rows = [
    ...monthly("VENMO PAYMENT TO LANDLORD", 1200, { day: 1 }),
    ...monthly("VENMO PAYMENT TO ROOMMATE", 45, { day: 15 }),
  ];
  const series = detect(rows);
  assert.equal(series.length, 2, "the two payments are not merged");
  const amounts = series.map((entry) => entry.amount).sort((a, b) => a - b);
  assert.deepEqual(amounts, [45, 1200]);
  const days = series.map((entry) => entry.day).sort((a, b) => a - b);
  assert.deepEqual(days, [1, 15]);
  // Every charge belongs to exactly one of them.
  const numberedRows = numbered(rows);
  for (const row of numberedRows) {
    const hits = series.filter((entry) => seriesForRow([entry], row));
    assert.equal(hits.length, 1, `${row.description} on ${row.transaction_date}`);
  }
});

test("a series is not every charge from its payee", () => {
  // The failure "every charge from Venmo" would produce: the $45 send filed as
  // Rent along with the $1,200 one.
  const rows = [
    ...monthly("VENMO PAYMENT TO LANDLORD", 1200, { day: 1 }),
    ...monthly("VENMO PAYMENT TO ROOMMATE", 45, { day: 15 }),
  ];
  const numberedRows = numbered(rows);
  const rent = detect(rows).find((entry) => entry.amount === 1200);
  const covered = numberedRows.filter((row) => seriesForRow([rent], row));
  assert.equal(covered.length, 12);
  assert.ok(covered.every((row) => row.description === "VENMO PAYMENT TO LANDLORD"));
});

test("a small change in the amount is still the same payment", () => {
  const rows = monthly("CITY WATER UTILITY", 46.8).map((row, index) => ({
    ...row,
    amount: String([46.8, 51.6, 49.2][index % 3]),
  }));
  const series = detect(rows);
  assert.equal(series.length, 1, "the utility bill is one series, not three");
  assert.equal(series[0].count, 12);
  assert.ok(Math.abs(series[0].amount - 49.2) < 0.01, `typical ${series[0].amount}`);
});

test("two very different amounts at one payee are never one band", () => {
  // $45, $52 and $59 chain into one band if the tolerance is applied pairwise;
  // they are three different payments and the bands must not swallow them.
  const rows = monthly("VENMO PAYMENT TO ROOMMATE", 45).map((row, index) => ({
    ...row,
    amount: String([45, 52, 59][index % 3]),
  }));
  const series = detect(rows);
  assert.equal(series.length, 0, "a band that wide is not a repeating payment");
});

test("a payment that moves a few days is still the same day", () => {
  // A weekend shifts a bill: the 2nd, the 4th, the 1st, the 5th.
  const rows = monthly("VERIZON WIRELESS", 95).map((row, index) => ({
    ...row,
    transaction_date: row.transaction_date.replace(/-02$/, `-0${[2, 4, 1, 5][index % 4]}`),
  }));
  const series = detect(rows);
  assert.equal(series.length, 1);
  assert.ok(Math.abs(series[0].day - 3) <= 2, `day ${series[0].day}`);
  assert.equal(series[0].count, 12);
});

test("a day outside the window is not the series", () => {
  const rows = monthly("VERIZON WIRELESS", 95);
  assert.equal(dayMatches("2026-03-06", 2), true, "four days is the edge");
  assert.equal(dayMatches("2026-03-07", 2), false, "five days is not");
  assert.equal(dayMatches("2026-03-30", 2), false);
  assert.equal(DAY_WINDOW, 4);
});

test("month end is clamped, so February's 28th is the 31st", () => {
  // A bill due on the 31st posts on the 28th in February and the 30th in April.
  assert.equal(dayOffset("2026-02-28", 31), 0);
  assert.equal(dayOffset("2026-04-30", 31), 0);
  assert.equal(dayOffset("2026-02-27", 31), 1);
  assert.equal(dayMatches("2026-02-24", 31), true);
  assert.equal(dayMatches("2026-02-23", 31), false);
  assert.equal(dayLabel(31), "month end");
  assert.equal(dayLabel(29), "month end");
  assert.equal(dayLabel(2), "the 2nd");
  assert.equal(dayLabel(22), "the 22nd");
  assert.equal(dayLabel(11), "the 11th");
  assert.equal(dayLabel(13), "the 13th");
});

test("a series whose day lands on month end is detected", () => {
  const rows = ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30"].map(
    (date) => ({
      transaction_date: date,
      description: "MORTGAGE PAYMENT",
      amount: "2100.00",
      card: "Checking",
      account_kind: "bank",
      direction: "out",
    }),
  );
  const series = detect(rows);
  assert.equal(series.length, 1);
  assert.equal(series[0].count, 6);
  assert.ok([30, 31].includes(series[0].day), `day ${series[0].day}`);
});

test("two months is not a habit, and a gap is allowed", () => {
  assert.equal(detect(monthly("NETFLIX.COM", 15.49, { months: 2 })).length, 0);
  // A skipped month still reads as the same bill: 12 months, one missing.
  const rows = monthly("NETFLIX.COM", 15.49).filter((row) => !row.transaction_date.startsWith("2026-06"));
  const series = detect(rows);
  assert.equal(series.length, 1);
  assert.equal(series[0].count, 11);
  assert.equal(series[0].months, 11);
});

test("a shop visited several times a month is not a bill", () => {
  // Four groceries a month, a different total each time, one of them near the
  // same day every month. The same charge does not come back, so it is not a
  // series however regular the visit looks.
  const rows = [];
  for (let month = 1; month <= 12; month += 1) {
    for (const [day, base] of [
      [3, 82.4],
      [9, 61.2],
      [17, 47.8],
      [24, 96.1],
    ]) {
      rows.push({
        transaction_date: `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
        description: "KROGER #118",
        amount: (base + month * 1.37 + day * 0.11).toFixed(2),
        card: "Checking",
      });
    }
  }
  assert.equal(detect(rows).length, 0);
});

test("a bill paid twice in one month is not offered as a monthly series", () => {
  // The second payment in a month means the same charge did not come back; a
  // different one did.
  const rows = monthly("CITY WATER UTILITY", 49.2);
  const extra = rows.map((row) => ({
    ...row,
    transaction_date: row.transaction_date.replace(/-09$/, "-19"),
  }));
  assert.equal(detect([...rows, ...extra]).length, 0);
});

test("biweekly pay is a series too", () => {
  const rows = [];
  for (let index = 0; index < 10; index += 1) {
    const start = new Date(Date.UTC(2026, 0, 2));
    start.setUTCDate(start.getUTCDate() + index * 14);
    rows.push({
      transaction_date: start.toISOString().slice(0, 10),
      description: "ACME CORP DIRECT DEP",
      amount: "2875.44",
      card: "Checking",
      account_kind: "bank",
      direction: "in",
    });
  }
  const series = detect(rows);
  assert.equal(series.length, 1);
  assert.equal(series[0].cadence, BIWEEKLY);
  assert.equal(series[0].count, 10);
  assert.equal(seriesWhen(series[0]), "about $2,875 · every two weeks · 10 payments");
});

test("an annual charge is a series", () => {
  const rows = [2024, 2025, 2026].map((year) => ({
    transaction_date: `${year}-03-14`,
    description: "STATE FARM INSURANCE",
    amount: "1180.00",
    card: "Checking",
    account_kind: "bank",
    direction: "out",
  }));
  const series = detect(rows);
  assert.equal(series.length, 1);
  assert.equal(series[0].cadence, "annual");
  assert.equal(series[0].count, 3);
  assert.equal(seriesWhen(series[0]), "about $1,180 · once a year · 3 payments");
});

test("a transfer or a card payment is not offered as an expense", () => {
  const rows = monthly("TRANSFER TO SAVINGS", 400);
  const flows = buildFlowModel({ rows });
  assert.equal(detectSeries(rows, { flowFor: (row) => flowForRow(flows, row) }).length, 0);
  // Without the flows it is just a row that comes back, which is what the
  // detection itself can see.
  assert.equal(detectSeries(rows).length, 1);
});

/* ---------- the rule a series saves ---------- */

test("the rule is the series' own numbers, and a little wider", () => {
  const [rent] = detect(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const rule = seriesRuleFrom(rent);
  assert.equal(rule.payee, "VENMO");
  assert.equal(rule.cadence, "monthly");
  assert.equal(rule.amountCents, 185000);
  assert.equal(rule.day, 2);
  assert.equal(rule.window, DAY_WINDOW);
  // 5% of $1,850, so next month's increase still lands in the category.
  assert.equal(rule.lowCents, 175750);
  assert.equal(rule.highCents, 194250);
  assert.equal(rule.id, rent.id);
});

test("the saved rule covers the series and nothing else from the payee", () => {
  const rows = numbered([
    ...monthly("VENMO PAYMENT TO R ELLISON", 1850),
    ...monthly("VENMO PAYMENT TO ROOMMATE", 45, { day: 15 }),
  ]);
  const [rent] = detect(rows);
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  for (const row of rows) {
    const covered = Boolean(seriesRuleFor(decisions, row));
    assert.equal(covered, row.description === "VENMO PAYMENT TO R ELLISON", `${row.description} ${row.amount}`);
  }
});

test("a saved rule applies to a charge there was no detection for", () => {
  // Next month's rent, uploaded on its own: one charge, nothing to detect from,
  // and the rule still files it. That is the point of saving a range and a day.
  const [rent] = detect(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  const nextMonth = {
    tx_id: "future-1",
    transaction_date: "2027-01-04",
    description: "VENMO PAYMENT TO R ELLISON",
    amount: "1885.00",
    card: "Checking",
    account_kind: "bank",
  };
  assert.equal(decisionFor(decisions, nextMonth).category, "Rent");
  assert.equal(decisionFor(decisions, nextMonth).fromSeries, true);
  // The other Venmo send in the same upload does not pick it up.
  const other = { ...nextMonth, tx_id: "future-2", amount: "45.00", transaction_date: "2027-01-15" };
  assert.equal(decisionFor(decisions, other).category, "");
});

test("a single-charge edit outranks the series, which outranks the merchant", () => {
  const rows = numbered(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const [rent] = detect(rows);
  let decisions = setMerchantDecision(emptyDecisions(), "VENMO PAYMENT TO R ELLISON", { category: "Venmo & Zelle" });
  assert.equal(decisionFor(decisions, rows[0]).category, "Venmo & Zelle");
  assert.equal(decisionFor(decisions, rows[0]).fromMerchant, true);

  decisions = setSeriesDecision(decisions, rent, { category: "Rent" });
  assert.equal(decisionFor(decisions, rows[0]).category, "Rent", "the series outranks the merchant");
  assert.equal(decisionFor(decisions, rows[0]).fromSeries, true);
  assert.equal(decisionFor(decisions, rows[0]).fromMerchant, false);

  decisions = setTransactionDecision(decisions, rows[0], { category: "Housing" });
  assert.equal(decisionFor(decisions, rows[0]).category, "Housing", "the one-off outranks both");
  // And the rest of the series still follows the rule.
  assert.equal(decisionFor(decisions, rows[1]).category, "Rent");
});

test("filing the same series twice replaces the rule instead of stacking", () => {
  const [rent] = detect(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  let decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  decisions = setSeriesDecision(decisions, rent, { category: "Housing" });
  assert.equal(Object.keys(decisions.series).length, 1);
  assert.equal(decisions.series[rent.id].category, "Housing");
  assert.equal(savedRuleId(decisions, rent), rent.id);
});

test("a rule can be taken back", () => {
  const [rent] = detect(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  const back = removeDecision(decisions, "series", rent.id);
  assert.equal(Object.keys(back.series).length, 0);
  assert.equal(decisionFor(back, rent.txIds.length ? { tx_id: rent.txIds[0], ...monthly("VENMO PAYMENT TO R ELLISON", 1850)[0] } : {}).category, "");
  // The rule's removal is a decision like any other: it is gone from the store.
  assert.equal(countDecisions(back), 0);
});

test("a series rule survives the backup round trip", () => {
  const [rent] = detect(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent", hidden: false });
  const payload = JSON.parse(JSON.stringify(exportDecisions(decisions)));
  assert.equal(payload.version, 3);
  const back = importDecisions(payload);
  assert.equal(back.ok, true);
  assert.deepEqual(back.decisions.series, decisions.series);
  assert.equal(decisionFor(back.decisions, monthly("VENMO PAYMENT TO R ELLISON", 1850)[0]).category, "Rent");
});

test("a hand-written or broken series rule is dropped, not trusted", () => {
  const { decisions, dropped } = normalizeDecisions({
    series: {
      good: { payee: "VENMO", lowCents: 175000, highCents: 195000, day: 2, window: 4, category: "Rent" },
      noPayee: { lowCents: 1, highCents: 2, category: "Rent" },
      noAnswer: { payee: "VENMO", lowCents: 1, highCents: 2 },
      inverted: { payee: "VENMO", lowCents: 200000, highCents: 100000, category: "Rent" },
      notAnObject: "nope",
    },
  });
  assert.deepEqual(Object.keys(decisions.series), ["good"]);
  assert.equal(decisions.series.good.cadence, "monthly", "a missing cadence defaults to monthly");
  assert.equal(dropped, 4);
});

test("a series rule is listed in Your changes and reads as a payment", () => {
  const [rent] = detect(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  const rows = listDecisions(decisions);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "series");
  assert.equal(rows[0].category, "Rent");
  assert.equal(rows[0].payee, "VENMO");
  assert.equal(rows[0].day, 2);
});

/* ---------- the list ---------- */

test("the list hides a series too small to be worth a line", () => {
  const [rent] = detect(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const [coffee] = detect(monthly("STARBUCKS 8821", 6.45));
  assert.equal(isWorthShowing(rent), true);
  assert.equal(isWorthShowing(coffee), false, "$6 a month is not a bill worth listing");
});

/* ---------- the sample ---------- */

test("the sample's rent is a Cash App series, and the roommate's half is one too", () => {
  const { rows, flows } = sampleRows();
  const series = detectSeries(rows, { flowFor: (row) => flowForRow(flows, row) });
  const rent = series.find((entry) => entry.direction !== "in" && entry.payeeKey === "CASH APP");
  const half = series.find((entry) => entry.direction === "in" && entry.amount === 925);
  const split = series.find((entry) => entry.direction !== "in" && entry.payeeKey === "VENMO" && entry.amount < 1000);
  assert.ok(rent, "the rent is a series");
  assert.equal(rent.count, 12);
  assert.equal(rent.amount, 1850);
  assert.equal(rent.day, 2);
  assert.ok(half, "the roommate's half is an incoming series");
  assert.equal(half.count, 12);
  assert.equal(half.day, 3);
  assert.equal(half.payeeKey, "VENMO");
  assert.equal(split.count, 12);
  assert.equal(split.amount, 45);
  assert.equal(split.day, 15);
  // The list is the bills, plus the money coming in that looks like a repayment.
  // A paycheque and a month of interest are repeating and are not on it.
  assert.deepEqual(
    listSeries(series).map((entry) => seriesLine(entry)),
    [
      "Cash App · about $1,850 · around the 2nd · 12 payments",
      "Venmo from J Kim · about $925 · around the 3rd · 12 payments",
      "Verizon Wireless · about $95 · around the 11th · 12 payments",
      "City Water Utility · about $49 · around the 9th · 12 payments",
      "Venmo · about $45 · around the 15th · 12 payments",
    ],
  );
});

test("the roommate's half is offered as a repayment, never applied", () => {
  const { rows, flows } = sampleRows();
  const series = detectSeries(rows, { flowFor: (row) => flowForRow(flows, row) });
  const suggestions = repaymentSuggestions(series);
  assert.equal(suggestions.length, 1, "one suggestion, for the one half");
  const [hint] = suggestions;
  assert.equal(hint.series.amount, 925);
  assert.equal(hint.bill.payeeKey, "CASH APP");
  assert.equal(hint.bill.amount, 1850);
  assert.equal(hint.share, 2, "it is half the rent");
  // Offering is not applying: nothing is filed until the visitor says so.
  const decisions = emptyDecisions();
  const covered = rows.filter((row) => seriesRuleFor(decisions, row) !== null);
  assert.equal(covered.length, 0);
});

test("filing the sample's rent leaves the other Venmo sends alone", () => {
  const { rows, flows } = sampleRows();
  const series = detectSeries(rows, { flowFor: (row) => flowForRow(flows, row) });
  const rent = series.find((entry) => entry.payeeKey === "CASH APP");
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  const loaded = loadTransactions({
    rows,
    useMerchantRules: true,
    flows,
    decisions,
  });
  const rentRows = loaded.filter((row) => row.category === "Rent");
  assert.equal(rentRows.length, 12, "the rent is filed as Rent");
  assert.ok(rentRows.every((row) => row.amount === 1850));
  const venmoRows = loaded.filter((row) => merchantKey(row.description) === "VENMO");
  assert.equal(venmoRows.length, 24, "the split and the friend are still Venmo & Zelle");
  assert.ok(venmoRows.every((row) => row.category === "Venmo & Zelle"));
});

test("a series rule outranks a merchant rule without deleting it", () => {
  // The visitor filed Venmo & Zelle for every Venmo send, then filed the rent
  // as Rent. The rent is Rent; the other sends keep the merchant answer rather
  // than losing it because the rent was filed.
  const rows = numbered([
    ...monthly("VENMO PAYMENT TO R ELLISON", 1850),
    ...monthly("VENMO PAYMENT TO ROOMMATE", 45, { day: 15 }),
  ]);
  const rent = detect(rows).find((entry) => entry.amount === 1850);
  let decisions = setMerchantDecision(emptyDecisions(), "VENMO PAYMENT TO R ELLISON", {
    category: "Venmo & Zelle",
  });
  decisions = setSeriesDecision(decisions, rent, { category: "Rent" });
  assert.equal(Object.keys(decisions.merchant).length, 1, "the merchant rule is still there");
  const rentRow = rows.find((row) => row.description === "VENMO PAYMENT TO R ELLISON");
  const otherRow = rows.find((row) => row.description === "VENMO PAYMENT TO ROOMMATE");
  assert.equal(decisionFor(decisions, rentRow).category, "Rent");
  assert.equal(decisionFor(decisions, otherRow).category, "Venmo & Zelle");
});

test("a backup saved before series rules existed still loads", () => {
  // A version-2 file has no `series` key. Bumping the version must not cost a
  // visitor the changes they already had.
  const old = {
    app: "budget-app",
    kind: "decisions",
    version: 2,
    decisions: {
      tx: { t1: { category: "Groceries", hidden: false, merchant: "KROGER", at: "2026-01-01" } },
      merchant: { "SHELL OIL": { category: "Gas", hidden: false, at: "2026-01-02" } },
      category: { Merchandise: "Household" },
      note: { t1: "split with Sam" },
      categories: { off: ["One-offs"], on: [] },
      view: "spending",
    },
  };
  const back = importDecisions(old);
  assert.equal(back.ok, true);
  assert.equal(back.dropped, 0);
  assert.deepEqual(back.decisions.series, {});
  assert.equal(back.decisions.tx.t1.category, "Groceries");
  assert.equal(back.decisions.note.t1, "split with Sam");
  assert.deepEqual(back.decisions.categories.off, ["One-offs"]);
  assert.equal(back.decisions.view, "spending");
});
