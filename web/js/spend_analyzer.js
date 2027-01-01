/** Month-selection and breakdown model behind the Spend analyzer view.
 *
 * Pure data: no DOM, no styling decisions beyond a rank so the view can shade
 * proportional bars from strongest (largest) to lightest (smallest).
 * Ordering always goes through bar_order.js so the largest row is on top.
 */

import { sortBarsDescending } from "./bar_order.js";
import { INCOME, REFUND, REPAYMENT, TRANSFER } from "./flow.js";

/**
 * True when a charge is a card payment or transfer rather than spending.
 *
 * Kept for the callers that read a raw row without a flow model. The analyzer
 * itself no longer asks this: every row arrives with its flow already decided,
 * so a card payment matched to the bank debit that paid it is a transfer on both
 * sides and an unmatched one is a single lump, neither of which this guess can
 * tell apart.
 */
export function isPaymentRow(row) {
  const flow = String(row?.flow ?? "");
  return flow === TRANSFER;
}

/** True when a row's own flow says it is not new spending.
 *
 * A repayment is money back for something that *was* spending, so it is not
 * new spending either — but it is part of the month's total, as a reduction.
 * ``isNonSpendingFlow`` is asked by the callers that mean "leave this out
 * entirely", so a repayment is excluded here and handled by the totals.
 */
export function isNonSpendingFlow(row) {
  const flow = String(row?.flow ?? "");
  return flow === TRANSFER || flow === INCOME || flow === REFUND || flow === REPAYMENT;
}

/** True when a row is money back against a category the visitor paid for. */
export function isRepayment(row) {
  return String(row?.flow ?? "") === REPAYMENT && Boolean(String(row?.repaymentFor ?? "").trim());
}

export const ANALYZER_TABS = ["category", "merchant"];

/** Share of the track the tallest month fills, leaving room for the avg line. */
export const BAR_HEADROOM = 0.88;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad(n) {
  return String(n).padStart(2, "0");
}

export function monthOf(row) {
  const raw = String(row?.month ?? row?.date ?? row?.transaction_date ?? "").slice(0, 7);
  return /^\d{4}-\d{2}$/.test(raw) ? raw : null;
}

export function monthName(ym) {
  const [year, month] = String(ym).split("-");
  const name = MONTH_NAMES[Number(month) - 1];
  return name ? `${name} ${year}` : String(ym);
}

export function shortMonth(ym) {
  const month = Number(String(ym).split("-")[1]);
  return MONTH_SHORT[month - 1] || String(ym);
}

export function monthYear(ym) {
  return Number(String(ym).slice(0, 4));
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

/**
 * True when `monthKey` is the calendar month we are currently inside and that
 * month has not finished yet. Such a month only holds part of its spending, so
 * including it would drag a "typical month" average down.
 */
export function isPartialMonth(monthKey, today) {
  const key = String(monthKey).slice(0, 7);
  const now = String(today).slice(0, 10);
  if (!/^\d{4}-\d{2}$/.test(key) || !/^\d{4}-\d{2}-\d{2}$/.test(now)) return false;
  if (key !== now.slice(0, 7)) return false;
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return Number(now.slice(8, 10)) < daysInMonth(year, month);
}

/**
 * Average monthly spend across the months the chart shows.
 *
 * The current, still-running month is left out (and reported as `excluded`) so
 * the line means "a typical full month" rather than being dragged down by a
 * partial one. Months with no spending still count, because they are months
 * the chart shows. When every shown month is partial the newest one is used
 * anyway, so the line is never undefined.
 *
 * @param {Array<{month: string, total: number}>} bars
 * @param {object} [options]
 * @param {string} [options.today] ISO date; defaults to the wall clock
 * @returns {{average: number, included: string[], excluded: string[], count: number}}
 */
export function averageMonthlySpend(bars, { today = null } = {}) {
  const todayIso = today
    ? String(today).slice(0, 10)
    : (() => {
        const now = new Date();
        return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      })();
  const list = (bars || []).filter((bar) => bar && bar.month);
  const full = list.filter((bar) => !isPartialMonth(bar.month, todayIso));
  const excluded = list.filter((bar) => isPartialMonth(bar.month, todayIso)).map((bar) => bar.month);

  const use = full.length ? full : list;
  const count = use.length;
  const average = count ? use.reduce((sum, bar) => sum + (Number(bar.total) || 0), 0) / count : 0;
  return {
    average,
    included: use.map((bar) => bar.month),
    excluded: full.length ? excluded : [],
    count,
  };
}

/** Sum and count spending per month. Credits subtract, so the total is net. */
export function monthTotals(rows) {
  const byMonth = new Map();
  for (const row of rows || []) {
    // A switched-off category is left out of the month's arithmetic entirely.
    if (row.categoryOff) continue;
    const month = monthOf(row);
    if (!month) continue;
    const amount = Number(row.amount) || 0;
    const entry = byMonth.get(month) || { month, total: 0, count: 0, credits: 0 };
    entry.total += amount;
    entry.count += 1;
    if (amount < 0) entry.credits += 1;
    byMonth.set(month, entry);
  }
  return byMonth;
}

export function yearsWithData(byMonth) {
  return [...new Set([...byMonth.keys()].map((month) => monthYear(month)))].sort((a, b) => a - b);
}

function contiguousMonths(year, firstMonth, lastMonth) {
  const months = [];
  for (let month = firstMonth; month <= lastMonth; month += 1) {
    months.push(`${year}-${pad(month)}`);
  }
  return months;
}

/** Months of one calendar year, contiguous from the first to the last with data. */
export function monthsInYear(byMonth, year) {
  const inYear = [...byMonth.keys()].filter((month) => monthYear(month) === Number(year)).sort();
  if (!inYear.length) return [];
  const first = Number(inYear[0].slice(5, 7));
  const last = Number(inYear[inYear.length - 1].slice(5, 7));
  return contiguousMonths(Number(year), first, last);
}

export function newestMonth(months) {
  let newest = null;
  for (const month of months || []) {
    if (!newest || month.month > newest) newest = month.month;
  }
  return newest;
}

export const OTHER_LABEL = "Other";

/** The field a breakdown groups on.
 *
 * Every category with spending in the month gets its own row. The charts fold
 * their long tail into "Other" for the year, but the breakdown does not: a
 * month has room to name what is in it, and folding here would hide a $237
 * insurance bill behind a label while a $2 category kept a row of its own.
 *
 * "Other" therefore means only what is genuinely filed under Other, which is
 * also what the chart's Other bar drills into.
 */
export function breakdownKey(row, tab) {
  if (tab === "merchant") return String(row?.description ?? "").trim() || "Unknown merchant";
  return String(row?.category ?? "").trim() || "Uncategorized";
}

export function rowsForMonth(rows, month) {
  return (rows || []).filter((row) => monthOf(row) === String(month));
}

export function rowsForBreakdownRow(rows, month, tab, name) {
  return rowsForMonth(rows, month).filter((row) => breakdownKey(row, tab) === name);
}

function toBreakdown(rows, tab) {
  const groups = new Map();
  for (const row of rows) {
    const name = breakdownKey(row, tab);
    const entry = groups.get(name) || { name, amount: 0, count: 0 };
    entry.amount += Number(row.amount) || 0;
    entry.count += 1;
    groups.set(name, entry);
  }
  return [...groups.values()];
}

/**
 * Build everything the analyzer renders.
 *
 * @param {object} options
 * @param {Array} options.rows categorized transactions (month/date/amount/category/description)
 * @param {string|null} [options.month] selected month (YYYY-MM); defaults to the newest
 * @param {"category"|"merchant"} [options.tab]
 * @param {number|null} [options.year] calendar year to show when no month is pinned
 * @param {string|null} [options.today] ISO date, for the partial-month average
 */
export function buildSpendAnalyzerModel({
  rows = [],
  month = null,
  tab = "category",
  year = null,
  today = null,
} = {}) {
  const activeTab = ANALYZER_TABS.includes(tab) ? tab : "category";
  const byMonth = monthTotals(rows);
  const years = yearsWithData(byMonth);
  const latest = years.length ? years[years.length - 1] : null;

  let selectedYear;
  if (month && byMonth.has(month)) selectedYear = monthYear(month);
  else if (year != null && years.includes(Number(year))) selectedYear = Number(year);
  else selectedYear = latest;

  const months = selectedYear == null ? [] : monthsInYear(byMonth, selectedYear);
  const newestInYear = months.length ? months[months.length - 1] : null;
  const selected = month && byMonth.has(month) ? month : newestInYear;

  // Leave headroom above the tallest bar so the average line and its label
  // have room when the average sits near the peak.
  const peak = months.reduce((max, key) => Math.max(max, byMonth.get(key)?.total || 0), 0);
  const scale = peak > 0 ? peak / BAR_HEADROOM : 0;
  const monthBars = months.map((key) => {
    const entry = byMonth.get(key) || { total: 0, count: 0, credits: 0 };
    return {
      month: key,
      label: monthName(key),
      short: shortMonth(key),
      total: entry.total,
      count: entry.count,
      credits: entry.credits || 0,
      heightPct: scale > 0 ? Math.max(2, (entry.total / scale) * 100) : 0,
      selected: key === selected,
    };
  });

  const monthRows = selected ? rowsForMonth(rows, selected) : [];
  // The month's total counts only what is switched on, and so does the
  // breakdown beneath it, so the percentages still add up to 100%.
  const countedRows = monthRows.filter((row) => !row.categoryOff);
  // A transfer between the owner's own accounts, income and a merchant refund
  // are not new spending, so they are not in this month's total or its
  // breakdown. The flow was decided once, when the statements were read; a row
  // that carries no flow (a caller passing raw rows) is counted as before.
  //
  // A repayment is the exception: it is money back against a bill the visitor
  // paid, so it is in the month as a negative. `loadTransactions` already wrote
  // it under the category it repays, with a negative amount.
  const spendingRows = countedRows.filter((row) => isRepayment(row) || !isNonSpendingFlow(row));
  const monthTotal = spendingRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);

  const ranked = sortBarsDescending(toBreakdown(spendingRows, activeTab), "amount");
  // A share is a share of what was spent, so the percentages are taken against
  // the gross (the sum of the positive rows). Dividing by the net would let a
  // refund push every other row's share above 100%.
  const gross = ranked.reduce((sum, entry) => sum + Math.max(0, entry.amount), 0);
  const breakdown = ranked.map((entry, index) => {
    // A category that nets to zero or below is a credit, not spending. It gets
    // no bar and no percentage, just its amount, and sits at the bottom.
    //
    // The Merchant tab is grouped by description, and a merchant's total can
    // legitimately be negative when a refund lands there; that is a merchant
    // with a credit, not a category that should lose its share. So the rule is
    // applied to categories only.
    const credit = activeTab === "category" && entry.amount <= 0;
    const pct = credit || gross <= 0 ? 0 : (entry.amount / gross) * 100;
    return {
      name: entry.name,
      amount: entry.amount,
      count: entry.count,
      credit,
      pct,
      pctLabel: credit ? "" : pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct)}%`,
      rank: index,
    };
  });
  breakdown.sort((a, b) => {
    if (a.credit !== b.credit) return a.credit ? 1 : -1;
    return a.credit ? a.amount - b.amount : b.amount - a.amount;
  });
  breakdown.forEach((row, index) => {
    row.rank = index;
  });
  const creditTotal = breakdown.reduce(
    (sum, row) => sum + (row.credit ? row.amount : 0),
    0,
  );

  // Every month's total already leaves out the switched-off categories, so the
  // average is the average of what is counted.
  const average = averageMonthlySpend(monthBars, { today });

  return {
    tab: activeTab,
    year: selectedYear,
    years,
    hasYearChoice: years.length > 1,
    months: monthBars,
    selected,
    monthName: selected ? monthName(selected) : "",
    monthTotal,
    monthCount: monthRows.length,
    breakdown,
    creditTotal,
    average,
  };
}
