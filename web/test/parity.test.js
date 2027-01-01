import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { formatAmount, parseDate, parseMoney } from "../js/combine_statements.js";
import { resolveDateRange, resolvePreset } from "../js/date_ranges.js";
import {
  bankAccountName,
  detectAccountKind,
  directionFromType,
  maskAccountNumber,
  maskCsvAccountNumbers,
} from "../js/bank_accounts.js";
import {
  accountNameFromFilename,
  importStatementFiles,
  mappingIsComplete,
  suggestColumns,
} from "../js/import_mapping.js";
import { buildFlowModel, flowForRow, flowFromRow, issuerHints, looksLikeCardPayment } from "../js/flow.js";
import { investmentName, looksLikeInvestment } from "../js/investing.js";
import { loadRules, matchMerchantRule, normalizeDescription, setRules } from "../js/merchant_rules.js";
import {
  dayMatches,
  dayOffset,
  detectSeries,
  isWorthShowing,
  listSeries,
  merchantKey,
  merchantName,
  repaymentSuggestions,
  ruleLabel,
  seriesLine,
  seriesRuleFor,
  seriesWhen,
} from "../js/repeating.js";
import { buildCashFlowModel } from "../js/cash_flow.js";
import { defaultDisabledCategories } from "../js/category_toggles.js";
import {
  CORE_CATEGORIES,
  aggregate,
  buildRuleReport,
  categoriesRolledIntoOther,
  displayCategoryFor,
  dropEdgePartialMonths as dropEdgeCats,
  getLastRuleHits,
  loadTransactions,
  normalizeCategory,
} from "../js/plot_categories.js";
import {
  dropEdgePartialMonths as dropEdgeCards,
  loadMonthlyByCard,
  monthlyTotals,
  movingAverage,
} from "../js/plot_spending.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/parity.json", import.meta.url), "utf8"));
const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

function close(actual, expected, epsilon = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
}

function closeMap(actual, expected, epsilon = 1e-6) {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  for (const key of Object.keys(expected)) close(actual[key], expected[key], epsilon);
}

function sampleFiles() {
  // Every bundled sample, the bank account included, because that is what the
  // Python fixture imports: the parity check has to see the same four files.
  const dir = new URL("../sample/", import.meta.url);
  return readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".csv"))
    .sort()
    .map((name) => [name, readFileSync(new URL(name, dir), "utf8")]);
}

test("parse_date matches Python", () => {
  for (const row of fixture.parse_date) {
    if (row.error) {
      assert.throws(() => parseDate(row.input));
    } else {
      assert.equal(parseDate(row.input), row.output);
    }
  }
});

test("parse_money and format_amount match Python", () => {
  for (const row of fixture.parse_money) {
    assert.equal(parseMoney(row.input), row.output);
  }
  const values = [0.0, -0.0, 1.2, -1.2, 1.225, 1.235];
  values.forEach((value, index) => {
    assert.equal(formatAmount(value), fixture.format_amount[index]);
  });
});

test("date-range presets match Python", () => {
  for (const [name, expected] of Object.entries(fixture.presets)) {
    const rng = resolvePreset(name, fixture.today);
    assert.equal(rng.start, expected.start);
    assert.equal(rng.end, expected.end);
    assert.equal(rng.label, expected.label);
  }
  const custom = resolveDateRange({ start: "2026-03-01", end: "2026-03", today: fixture.today });
  assert.equal(custom.start, fixture.custom_range.start);
  assert.equal(custom.end, fixture.custom_range.end);
  assert.equal(custom.label, fixture.custom_range.label);
});

test("column guesses and account names match Python", () => {
  for (const row of fixture.suggest_columns) {
    const [mode, cols] = suggestColumns(row.headers);
    assert.equal(mode, row.amount_mode);
    assert.deepEqual(cols, row.columns);
  }
  for (const row of fixture.bank_suggest_columns) {
    const [mode, cols] = suggestColumns(row.headers);
    assert.equal(mode, row.amount_mode);
    assert.deepEqual(cols, row.columns);
  }
  for (const row of fixture.account_names) {
    assert.equal(accountNameFromFilename(row.filename), row.account);
  }
});

test("bank detection, masking and naming match Python", () => {
  for (const row of fixture.bank_account_kinds) {
    const { kind } = detectAccountKind({ headers: row.headers });
    assert.equal(kind, row.kind, `kind for ${row.headers.join(", ")}`);
  }
  assert.equal(maskAccountNumber(fixture.bank_masking.full), fixture.bank_masking.masked);
  assert.equal(maskCsvAccountNumbers(fixture.bank_masking.csv), fixture.bank_masking.csv);
  assert.equal(fixture.bank_masking.csv_is_stable, true, "masking twice changes nothing");
  assert.equal(
    bankAccountName("Checking", "3756"),
    fixture.bank_helpers.bank_account_name,
  );
  assert.equal(
    bankAccountName("Savings", ""),
    fixture.bank_helpers.bank_account_name_no_digits,
  );
  for (const [value, expected] of Object.entries(fixture.bank_helpers.direction_from_type)) {
    assert.equal(directionFromType(value), expected, `direction for ${JSON.stringify(value)}`);
  }
});

test("a bank statement imports the same way in both apps", () => {
  const text = [
    "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance",
    "62913756,ACME CORP DIRECT DEP,2026-01-01,Credit,2875.44,6287.99",
    "62913756,VENMO PAYMENT TO R ELLISON,2026-01-02,Debit,1850.00,4437.99",
    "62913756,CAPITAL ONE CARD PAYMENT,2026-01-08,Debit,616.55,3821.44",
    "62913756,INTEREST PAYMENT,2026-01-28,Credit,1.85,3823.29",
    "",
  ].join("\n");
  const result = importStatementFiles([["Checking.csv", text]]);
  assert.deepEqual(result.stats, fixture.bank_import.stats);
  result.transactions.forEach((tx, index) => {
    assert.deepEqual(tx, fixture.bank_import.transactions[index]);
  });
  result.reports.forEach((report, index) => {
    const expected = fixture.bank_import.reports[index];
    assert.equal(report.name, expected.name);
    assert.equal(report.status, expected.status);
    assert.deepEqual(report.accounts, expected.accounts);
    assert.equal(report.rows_kept, expected.rows_kept);
    assert.equal(report.columns_used, expected.columns_used);
    assert.equal(report.account_kind, expected.account_kind);
    assert.equal(report.account_last4, expected.account_last4);
  });
});

test("sample import matches Python transactions", () => {
  const result = importStatementFiles(sampleFiles());
  assert.deepEqual(result.stats, fixture.import.stats);
  assert.equal(result.transactions.length, fixture.import.transactions.length);
  result.transactions.forEach((tx, index) => {
    assert.deepEqual(tx, fixture.import.transactions[index]);
  });
  result.reports.forEach((report, index) => {
    const expected = fixture.import.reports[index];
    assert.equal(report.name, expected.name);
    assert.equal(report.status, expected.status);
    assert.deepEqual(report.accounts, expected.accounts);
    assert.equal(report.rows_kept, expected.rows_kept);
    assert.equal(report.columns_used, expected.columns_used);
  });
});

test("category aggregation matches Python", () => {
  const rows = fixture.import.transactions;
  // The flow model decides which rows are spending, so both apps are asked with
  // it: a card payment is a transfer on both sides and is left out.
  const flows = buildFlowModel({ rows });
  const loaded = loadTransactions({
    rows,
    normalize: true,
    useMerchantRules: true,
    dropVenmoPaybacks: false,
    flows,
  });
  assert.equal(loaded.length, fixture.categories.loaded_count);
  assert.equal(getLastRuleHits(), fixture.categories.rule_hits);
  const trimmed = dropEdgeCats(loaded);
  assert.equal(trimmed.length, fixture.categories.trimmed_count);
  const [categories, totals, months, monthly] = aggregate(trimmed, { always: CORE_CATEGORIES });
  assert.deepEqual(categories, fixture.categories.categories);
  closeMap(totals, fixture.categories.totals);
  assert.deepEqual(months, fixture.categories.months);
  for (const month of months) closeMap(monthly[month], fixture.categories.monthly[month]);
  const [named, remainder, detail] = categoriesRolledIntoOther(
    categories,
    totals,
    8,
    CORE_CATEGORIES,
  );
  assert.deepEqual(named, fixture.categories.named);
  assert.deepEqual(remainder, fixture.categories.remainder);
  assert.equal(detail.length, fixture.categories.other_detail.length);
});

test("date-range filtering matches Python", () => {
  const ytd = resolvePreset("ytd", fixture.today);
  const rows = loadTransactions({
    rows: fixture.import.transactions,
    normalize: true,
    useMerchantRules: true,
    dateRange: ytd,
    dropVenmoPaybacks: false,
    flows: buildFlowModel({ rows: fixture.import.transactions }),
  });
  assert.equal(rows.length, fixture.ytd.count);
});

test("card monthly aggregation matches Python", () => {
  const [months, cardNames, data] = loadMonthlyByCard({
    rows: fixture.import.transactions,
    dropVenmoPaybacks: false,
    flows: buildFlowModel({ rows: fixture.import.transactions }),
  });
  const [trimmedMonths, trimmedData] = dropEdgeCards(months, data, {
    rows: fixture.import.transactions,
  });
  assert.deepEqual(trimmedMonths, fixture.cards.months);
  assert.deepEqual(cardNames, fixture.cards.card_names);
  const totals = monthlyTotals(trimmedMonths, cardNames, trimmedData);
  totals.forEach((value, index) => close(value, fixture.cards.totals[index]));
  const ma = movingAverage(totals, 3);
  ma.forEach((value, index) => {
    if (value == null) assert.equal(fixture.cards.moving_average[index], null);
    else close(value, fixture.cards.moving_average[index]);
  });
});

test("rule report matches Python", () => {
  const report = buildRuleReport({
    rows: fixture.import.transactions,
    dropVenmoPaybacks: false,
    flows: buildFlowModel({ rows: fixture.import.transactions }),
  });
  assert.equal(report.rule_hits, fixture.rule_report.rule_hits);
  closeMap(report.bank_totals, fixture.rule_report.bank_totals);
  closeMap(report.refined_totals, fixture.rule_report.refined_totals);
  assert.equal(report.transitions.length >= fixture.rule_report.transitions.length, true);
  fixture.rule_report.transitions.forEach((row, index) => {
    assert.equal(report.transitions[index].from, row.from);
    assert.equal(report.transitions[index].to, row.to);
    assert.equal(report.transitions[index].count, row.count);
    close(report.transitions[index].dollars, row.dollars);
  });
});

test("normalize_category matches Python", () => {
  for (const row of fixture.normalize_category) {
    assert.equal(normalizeCategory(row.input), row.output);
  }
});

test("merchant rule hits match Python", () => {
  for (const row of fixture.merchant_rules) {
    assert.equal(normalizeDescription(row.description), row.normalized);
    assert.equal(matchMerchantRule(row.description), row.category);
  }
});

test("manual override import stays complete", () => {
  const text = readFileSync(new URL("../sample/2026 Discover.csv", import.meta.url), "utf8");
  const headers = text.split(/\r?\n/)[0].split(",");
  const [mode, cols] = suggestColumns(headers);
  const mapping = {
    card: "Discover",
    amount_mode: mode,
    columns: cols,
    spend_only: true,
    invert_amount: false,
  };
  assert.equal(mappingIsComplete(mapping), fixture.override_import.complete);
  const result = importStatementFiles([["2026 Discover.csv", text]], { "2026 Discover.csv": mapping });
  assert.equal(result.stats.final, fixture.override_import.final);
});

test("the flow model matches Python", () => {
  const rows = fixture.import.transactions;
  const model = buildFlowModel({ rows });
  // A kind with no rows is absent from the Python fixture, so it reads as 0.
  for (const kind of ["spending", "income", "refund", "transfer"]) {
    assert.equal(model.counts[kind] || 0, fixture.flow.counts[kind] || 0, kind);
  }
  assert.equal(model.counts.matched, fixture.flow.matched);
  assert.equal(model.counts.unmatched, fixture.flow.unmatched);
  assert.equal(model.pairs.length, fixture.flow.pairs);
  assert.equal(model.unmatchedPayments.length, fixture.flow.unmatched);

  assert.equal(model.flows.size, rows.length, "one flow per row");
  for (const row of fixture.flow.cases) {
    const { kind } = flowFromRow({
      description: row.description,
      account_kind: row.account_kind,
      amount: row.amount,
      direction: "",
    });
    assert.equal(kind, row.kind, `${row.description} (${row.account_kind || "card"})`);
  }
  for (const [description, hints] of Object.entries(fixture.flow.issuer_hints)) {
    assert.deepEqual(issuerHints(description), hints, description);
  }
  for (const [description, expected] of Object.entries(fixture.flow.card_payment_readings)) {
    assert.equal(looksLikeCardPayment(description), expected, description);
  }
});

test("investing detection matches Python", () => {
  for (const row of fixture.flow.investment_cases) {
    assert.equal(looksLikeInvestment(row.description), row.investing, row.description);
    assert.equal(investmentName(row.description), row.name, row.description);
  }
  // The direction the bank's Type column supplies, which is what decides a
  // "Withdrawal to ROBINHOOD" contribution.
  for (const row of fixture.flow.investment_direction_cases) {
    assert.equal(
      looksLikeInvestment(row.description, { direction: row.direction }),
      row.investing,
      `${row.description} (${row.direction || "no direction"})`,
    );
  }
});

test("the cash flow totals match Python", () => {
  const rows = fixture.import.transactions;
  const flows = buildFlowModel({ rows });
  const categoryFor = displayCategoryFor;
  const isOff = (category) => defaultDisabledCategories().has(category);
  const model = buildCashFlowModel({ rows, flows, categoryFor, isOff });
  close(model.totalIn, fixture.cash_flow.total_in, 0.01);
  close(model.totalOut, fixture.cash_flow.total_out, 0.01);
  close(model.totalInvested, fixture.cash_flow.total_invested, 0.01);
  close(model.net, fixture.cash_flow.net, 0.01);
  close(model.savingsRate, fixture.cash_flow.savings_rate, 1e-9);
  assert.deepEqual(model.months, fixture.cash_flow.months);
  // And the same year with the Investing switch on.
  const asSpent = buildCashFlowModel({ rows, flows, categoryFor, isOff, investingInSpending: true });
  close(asSpent.totalOut, fixture.cash_flow.as_spent_total_out, 0.01);
  close(asSpent.net, fixture.cash_flow.as_spent_net, 0.01);
});

test("the flow model keys every row, even without a tx_id", () => {
  // The bug the reconciliation found: the Python fallback key was date plus
  // description, which merged a bank and a card charge at the same shop on the
  // same day. Four rows collapsed and the two apps disagreed by four.
  const rows = fixture.import.transactions;
  const model = buildFlowModel({ rows });
  assert.equal(model.flows.size, rows.length, "one flow per row");
  const kinds = { spending: 0, income: 0, refund: 0, transfer: 0 };
  for (const flow of model.flows.values()) kinds[flow.kind] += 1;
  assert.equal(kinds.spending, fixture.flow.counts.spending);
  assert.equal(kinds.income, fixture.flow.counts.income);
  assert.equal(kinds.transfer, fixture.flow.counts.transfer);
});

test("repeating-payment detection matches Python", () => {
  const rows = fixture.import.transactions;
  const flows = buildFlowModel({ rows });
  const series = detectSeries(rows, { flowFor: (row) => flowForRow(flows, row) });
  const expected = fixture.repeating.series;
  assert.equal(series.length, expected.length, "the same number of series");
  series.forEach((entry, index) => {
    const want = expected[index];
    assert.equal(entry.payeeKey, want.payee_key, `payee ${index}`);
    assert.equal(entry.payee, want.payee, `name ${index}`);
    assert.equal(entry.direction, want.direction, `direction ${index}`);
    assert.equal(entry.counterparty, want.counterparty, `counterparty ${index}`);
    assert.equal(entry.cadence, want.cadence, `cadence ${index}`);
    close(entry.amount, want.amount, 0.01);
    close(entry.amountLow, want.amount_low, 0.01);
    close(entry.amountHigh, want.amount_high, 0.01);
    assert.equal(entry.day, want.day, `day ${index}`);
    assert.equal(entry.window, want.window, `window ${index}`);
    assert.equal(entry.count, want.count, `count ${index}`);
    assert.equal(entry.months, want.months, `months ${index}`);
    assert.equal(entry.first, want.first, `first ${index}`);
    assert.equal(entry.last, want.last, `last ${index}`);
    assert.equal(seriesWhen(entry), want.line, `wording ${index}`);
    assert.equal(isWorthShowing(entry), want.shown, `shown ${index}`);
  });
  // The order the list draws them in, which is largest first.
  assert.deepEqual(
    series.filter(isWorthShowing).map((entry) => seriesWhen(entry)),
    fixture.repeating.shown,
  );
  // And the list itself: every bill, plus the money in that looks like a
  // repayment. A paycheque is repeating and is not on it.
  assert.deepEqual(listSeries(series).map((entry) => seriesLine(entry)), fixture.repeating.listed);
  // The suggestion is an offer, not an answer.
  assert.deepEqual(
    repaymentSuggestions(series).map((entry) => ({
      series: entry.series.id,
      bill: entry.bill.payeeKey,
      bill_amount: Number(entry.bill.amount.toFixed(2)),
      share: entry.share,
      days: entry.days,
    })),
    fixture.repeating.suggestions,
  );
});

test("the payee key and the day window match Python", () => {
  for (const row of fixture.repeating.payee_keys) {
    assert.equal(merchantKey(row.description), row.key, row.description);
    assert.equal(merchantName(row.description), row.name, row.description);
  }
  for (const row of fixture.repeating.day_window) {
    assert.equal(dayMatches(row.date, row.day), row.matches, `${row.date} for the ${row.day}`);
    close(dayOffset(row.date, row.day), row.offset, 1e-9);
  }
});

test("a saved series rule covers the same charges in both apps", () => {
  const rows = fixture.import.transactions;
  const decisions = {
    series: {
      [fixture.repeating.rent_rule.id]: {
        payee: "CASH APP",
        direction: "out",
        cadence: "monthly",
        amountCents: 185000,
        lowCents: 175750,
        highCents: 194250,
        day: 2,
        window: 4,
        category: fixture.repeating.rent_rule.category,
      },
    },
  };
  const covered = rows
    .filter((row) => merchantKey(row.description) === "CASH APP")
    .map((row) => ({
      date: row.transaction_date,
      description: row.description,
      amount: row.amount,
      covered: Boolean(seriesRuleFor(decisions, row)),
    }));
  assert.deepEqual(covered, fixture.repeating.rent_matches);
  assert.equal(covered.filter((row) => row.covered).length, 12);
});

test("a saved repayment rule covers the same charges in both apps", () => {
  const rows = fixture.import.transactions;
  const decisions = { series: { [fixture.repeating.repayment_rule.id]: {
    payee: "VENMO",
    direction: "in",
    counterparty: "J Kim",
    cadence: "monthly",
    amountCents: 92500,
    lowCents: 87875,
    highCents: 97125,
    day: 3,
    window: 4,
    category: "",
    flow: "repayment",
    repaymentFor: fixture.repeating.repayment_rule.repaymentFor,
  } } };
  const covered = rows
    .filter((row) => merchantKey(row.description) === "VENMO")
    .map((row) => ({
      date: row.transaction_date,
      description: row.description,
      amount: row.amount,
      covered: Boolean(seriesRuleFor(decisions, row)),
    }));
  assert.deepEqual(covered, fixture.repeating.repayment_matches);
  assert.equal(covered.filter((row) => row.covered).length, 12);
  // And the change line says the same thing in both apps, "from J Kim" and the
  // target included.
  assert.equal(ruleLabel({ ...decisions.series[fixture.repeating.repayment_rule.id], key: fixture.repeating.repayment_rule.id }), fixture.repeating.repayment_rule.label);
});
