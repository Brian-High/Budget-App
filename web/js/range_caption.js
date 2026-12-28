/** Wording for the applied date range, so labels always match the filter. */

/** Human wording for a resolved range (see date_ranges.js / date_defaults.js). */
export function rangeCaption(range) {
  if (!range) return "";
  if (!range.start && !range.end) return "all time";
  const label = String(range.label || "");
  if (label.startsWith("year to date")) {
    return `${label} (Jan 1 – ${range.end})`;
  }
  if (range.start && range.end) return `${range.start} – ${range.end}`;
  return label;
}

/** Short note under the date-range control for the year-to-date default. */
export function ytdNote(range, todayIso) {
  if (!range || range.label === undefined) return "";
  if (!String(range.label || "").startsWith("year to date")) return "";
  if (range.fallback) {
    return `No ${todayIso ? Number(String(todayIso).slice(0, 4)) : "current"} transactions yet, so this shows all of ${range.year}.`;
  }
  const end = range.end === todayIso ? "today" : range.end;
  return `Jan 1, ${range.year} through ${end}.`;
}

/** Title used above the category chart, e.g. "Spending by category (year to date)". */
export function categoryTitle(range, { fallback = "Spending by category" } = {}) {
  const label = String(range?.label || "");
  if (!label || label === "all time") return fallback;
  if (label.startsWith("year to date")) return `${fallback} (${label})`;
  return `${fallback} (${rangeCaption(range)})`;
}
