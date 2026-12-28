/** Data-aware default date range: "year to date" that always has data behind it.
 *
 * The preset itself (Jan 1 of the current year → today) is the right idea, but
 * it silently returns nothing when the newest statement is from a previous year
 * (or when the wall clock has just rolled into January). The default range here
 * anchors to the data: the current year when it has transactions, otherwise the
 * newest year that does. The label always describes the range that was applied.
 */

import { dateRange, todayLocal } from "./date_ranges.js";

function pad(n) {
  return String(n).padStart(2, "0");
}

export function ymd(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function yearEnd(year) {
  return `${year}-12-31`;
}

function isoToday(today) {
  const t = todayLocal(today);
  return { t, iso: ymd(t.year, t.month, t.day) };
}

function yearsOf(rows) {
  const years = new Set();
  for (const row of rows || []) {
    const raw = String(row?.transaction_date ?? row?.date ?? "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) years.add(Number(raw.slice(0, 4)));
  }
  return [...years].sort((a, b) => a - b);
}

function newestIso(rows, year = null) {
  let newest = null;
  for (const row of rows || []) {
    const raw = String(row?.transaction_date ?? row?.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) continue;
    if (year != null && Number(raw.slice(0, 4)) !== Number(year)) continue;
    if (!newest || raw > newest) newest = raw;
  }
  return newest;
}

/** Pick the calendar year a default "year to date" view should cover. */
export function ytdYear(rows, today) {
  const { t } = isoToday(today);
  const years = yearsOf(rows);
  if (years.includes(t.year)) return t.year;
  if (years.length) return years[years.length - 1];
  return t.year;
}

/**
 * Resolve the default range: Jan 1 of the year that has data → today/newest.
 *
 * @param {object} options
 * @param {Array} [options.rows] transactions (any rows with a date field)
 * @param {string|Date|object} [options.today] overrides the wall clock
 * @returns {{start: string, end: string, label: string, year: number, fallback: boolean}}
 */
export function resolveYearToDate({ rows = [], today = null } = {}) {
  const { t, iso } = isoToday(today);
  const year = ytdYear(rows, t);
  const fallback = year !== t.year;
  const start = ymd(year, 1, 1);
  const newest = newestIso(rows, year);

  // Open-ended on the end date: "through today" while the year is running,
  // through the newest transaction in that year once the year is in the past.
  let end;
  if (year === t.year) end = newest && newest > iso ? newest : iso;
  else end = newest || yearEnd(year);

  const range = dateRange(start, end, fallback ? `year to date (${year})` : "year to date");
  return Object.assign(range, { year, fallback });
}

/** True when a resolved range covers Jan 1 → today of the current year. */
export function isCurrentYearToDate(range, today) {
  if (!range?.start || !range?.end) return false;
  const { t, iso } = isoToday(today);
  return range.start === ymd(t.year, 1, 1) && range.end >= iso;
}
