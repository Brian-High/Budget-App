/** Wording for the applied date range, so labels always match the filter.
 *
 * One human format everywhere: "Jan 1, 2026 through today" or
 * "Jan 1, 2026 – Dec 30, 2026". No raw ISO bounds in the interface.
 */

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-01-01" -> "Jan 1, 2026". Anything unparsable is returned as-is. */
export function humanDate(iso) {
  const raw = String(iso || "").slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return raw;
  const [, year, month, day] = match;
  return `${MONTH_SHORT[Number(month) - 1] || month} ${Number(day)}, ${year}`;
}

/** Human wording for a resolved range (see date_ranges.js / date_defaults.js). */
export function rangeCaption(range, { today = null } = {}) {
  if (!range) return "";
  if (!range.start && !range.end) return "all time";
  const label = String(range.label || "");
  if (label.startsWith("year to date")) {
    const year = String(range.start || range.end).slice(0, 4);
    if (!range.end) return `Jan 1, ${year}`;
    if (today && String(range.end).slice(0, 10) === String(today).slice(0, 10)) {
      return `Jan 1, ${year} through today`;
    }
    return `Jan 1, ${year} – ${humanDate(range.end)}`;
  }
  if (range.start && range.end) return `${humanDate(range.start)} – ${humanDate(range.end)}`;
  return label;
}

/**
 * The only note worth showing under the date control: the year-to-date default
 * fell back to an older year. A plain "Jan 1 through today" is already in the
 * page caption, so it is not repeated here.
 */
export function ytdFallbackNote(range) {
  if (!range || !range.fallback) return "";
  return `No transactions yet this year, so this shows all of ${range.year}.`;
}
