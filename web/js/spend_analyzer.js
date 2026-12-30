/** Month-selection and breakdown model behind the Spend analyzer view.
 *
 * Pure data: no DOM, no styling decisions beyond a rank so the view can shade
 * proportional bars from strongest (largest) to lightest (smallest).
 * Ordering always goes through bar_order.js so the largest row is on top.
 */

import { sortBarsDescending } from "./bar_order.js";
import { isOneOffs } from "./plot_categories.js";

export const ANALYZER_MAX_ROWS = 6;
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
    const month = monthOf(row);
    if (!month) continue;
    const amount = Number(row.amount) || 0;
    const entry = byMonth.get(month) || {
      month,
      total: 0,
      count: 0,
      credits: 0,
      oneOffs: 0,
      typical: 0,
    };
    entry.total += amount;
    entry.count += 1;
    if (amount < 0) entry.credits += 1;
    // A one-off purchase still counts in the month; it is only kept out of the
    // typical-month figure the average line and the Averages tab quote.
    if (isOneOffs(row.category)) entry.oneOffs += amount;
    else entry.typical += amount;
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
 * `foldInto` names the categories the charts rolled into "Other"; the breakdown
 * folds them the same way so one screen never calls the same money two things.
 */
export function breakdownKey(row, tab, foldInto = null) {
  if (tab === "merchant") return String(row?.description ?? "").trim() || "Unknown merchant";
  const name = String(row?.category ?? "").trim() || "Uncategorized";
  if (foldInto && foldInto.has(name)) return OTHER_LABEL;
  return name;
}

export function rowsForMonth(rows, month) {
  return (rows || []).filter((row) => monthOf(row) === String(month));
}

export function rowsForBreakdownRow(rows, month, tab, name, foldInto = null) {
  return rowsForMonth(rows, month).filter((row) => breakdownKey(row, tab, foldInto) === name);
}

function toBreakdown(rows, tab, foldInto) {
  const groups = new Map();
  for (const row of rows) {
    const name = breakdownKey(row, tab, foldInto);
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
 * @param {number} [options.maxRows] rows shown before "Show all"
 * @param {boolean} [options.all] ignore maxRows
 */
export function buildSpendAnalyzerModel({
  rows = [],
  month = null,
  tab = "category",
  year = null,
  maxRows = ANALYZER_MAX_ROWS,
  all = false,
  today = null,
  foldInto = null,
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
    const entry = byMonth.get(key) || { total: 0, count: 0, credits: 0, oneOffs: 0, typical: 0 };
    return {
      month: key,
      label: monthName(key),
      short: shortMonth(key),
      total: entry.total,
      count: entry.count,
      credits: entry.credits || 0,
      oneOffs: entry.oneOffs || 0,
      typical: entry.typical || 0,
      heightPct: scale > 0 ? Math.max(2, (entry.total / scale) * 100) : 0,
      selected: key === selected,
    };
  });

  const monthRows = selected ? rowsForMonth(rows, selected) : [];
  const monthTotal = monthRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const folded = activeTab === "category" && foldInto ? new Set(foldInto) : null;
  const ranked = sortBarsDescending(toBreakdown(monthRows, activeTab, folded), "amount");
  const breakdown = ranked.map((entry, index) => {
    const pct = monthTotal > 0 ? (entry.amount / monthTotal) * 100 : 0;
    return {
      name: entry.name,
      amount: entry.amount,
      count: entry.count,
      pct,
      pctLabel: pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct)}%`,
      rank: index,
    };
  });
  const visible = all ? breakdown : breakdown.slice(0, Math.max(1, Number(maxRows) || ANALYZER_MAX_ROWS));

  // The average is a typical month, so it is built from each month's total
  // without its one-off purchases. The bars keep the full total.
  const typicalBars = monthBars.map((bar) => ({ month: bar.month, total: bar.typical }));
  const average = averageMonthlySpend(typicalBars, { today });
  const oneOffsTotal = monthBars.reduce((sum, bar) => sum + bar.oneOffs, 0);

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
    foldInto: folded ? [...folded] : [],
    visible,
    hiddenCount: breakdown.length - visible.length,
    all,
    average,
    oneOffsTotal,
    hasOneOffs: monthBars.some((bar) => bar.oneOffs !== 0),
  };
}
