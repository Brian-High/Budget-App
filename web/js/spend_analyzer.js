/** Month-selection and breakdown model behind the Spend analyzer view.
 *
 * Pure data: no DOM, no styling decisions beyond a rank so the view can shade
 * proportional bars from strongest (largest) to lightest (smallest).
 * Ordering always goes through bar_order.js so the largest row is on top.
 */

import { sortBarsDescending } from "./bar_order.js";

export const ANALYZER_MAX_ROWS = 6;
export const ANALYZER_TABS = ["category", "merchant"];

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

/** Sum and count spending per month. */
export function monthTotals(rows) {
  const byMonth = new Map();
  for (const row of rows || []) {
    const month = monthOf(row);
    if (!month) continue;
    const amount = Number(row.amount) || 0;
    const entry = byMonth.get(month) || { month, total: 0, count: 0 };
    entry.total += amount;
    entry.count += 1;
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

/** The field a breakdown groups on. */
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

  const peak = months.reduce((max, key) => Math.max(max, byMonth.get(key)?.total || 0), 0);
  const monthBars = months.map((key) => {
    const entry = byMonth.get(key) || { total: 0, count: 0 };
    return {
      month: key,
      label: monthName(key),
      short: shortMonth(key),
      total: entry.total,
      count: entry.count,
      heightPct: peak > 0 ? Math.max(2, (entry.total / peak) * 100) : 0,
      selected: key === selected,
    };
  });

  const monthRows = selected ? rowsForMonth(rows, selected) : [];
  const monthTotal = monthRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const ranked = sortBarsDescending(toBreakdown(monthRows, activeTab), "amount");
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
    visible,
    hiddenCount: breakdown.length - visible.length,
    all,
  };
}
