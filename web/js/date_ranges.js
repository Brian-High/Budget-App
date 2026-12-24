/** Date-range presets and parsing. Mirrors date_ranges.py. */

export const PRESETS = {
  last_month: "Previous full calendar month",
  last_3_months: "From the 1st of the month two months ago through today",
  ytd: "January 1 of this year through today",
  last_year: "Full previous calendar year",
  all: "No date filter (entire dataset)",
};

export function iso(d) {
  if (!d) return null;
  if (typeof d === "string") return d.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseIsoDate(value) {
  const text = String(value || "").slice(0, 10);
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`Invalid ISO date: ${value}`);
  return { year: +m[1], month: +m[2], day: +m[3], iso: text };
}

export function todayLocal(today) {
  if (!today) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  }
  if (typeof today === "string") return parseIsoDate(today);
  if (today.year) return today;
  return { year: today.getFullYear(), month: today.getMonth() + 1, day: today.getDate() };
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function ymd(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function shiftMonth(year, month, delta) {
  const idx = year * 12 + (month - 1) + delta;
  return [Math.floor(idx / 12), (idx % 12) + 1];
}

function monthEnd(year, month) {
  const last = new Date(year, month, 0).getDate();
  return ymd(year, month, last);
}

export function dateRange(start, end, label) {
  return {
    start: start || null,
    end: end || null,
    label,
    contains(d) {
      const value = typeof d === "string" ? d.slice(0, 10) : iso(d);
      if (this.start && value < this.start) return false;
      if (this.end && value > this.end) return false;
      return true;
    },
    containsIso(isoDate) {
      return this.contains(String(isoDate).slice(0, 10));
    },
  };
}

export function resolvePreset(name, today) {
  const t = todayLocal(today);
  const key = String(name || "").trim().toLowerCase().replace(/-/g, "_").replace(/ /g, "_");

  if (key === "all" || key === "everything") {
    return dateRange(null, null, "all time");
  }
  if (key === "last_month" || key === "prev_month" || key === "previous_month") {
    const [y, m] = shiftMonth(t.year, t.month, -1);
    return dateRange(ymd(y, m, 1), monthEnd(y, m), "last month");
  }
  if (key === "last_3_months" || key === "last3months" || key === "last_3_month") {
    const [y, m] = shiftMonth(t.year, t.month, -2);
    return dateRange(ymd(y, m, 1), ymd(t.year, t.month, t.day), "last 3 months");
  }
  if (key === "ytd" || key === "year_to_date") {
    return dateRange(ymd(t.year, 1, 1), ymd(t.year, t.month, t.day), "year to date");
  }
  if (key === "last_year" || key === "previous_year" || key === "prev_year") {
    const y = t.year - 1;
    return dateRange(ymd(y, 1, 1), ymd(y, 12, 31), "last year");
  }
  const known = Object.keys(PRESETS).sort().join(", ");
  throw new Error(`Unknown date range preset ${JSON.stringify(name)}. Choose one of: ${known}`);
}

export function parseDateArg(value) {
  value = String(value || "").trim();
  let m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = value.match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return ymd(+m[3], +m[1], +m[2]);
  m = value.match(/^(\d{4})-(\d{2})$/);
  if (m) return ymd(+m[1], +m[2], 1);
  throw new Error(
    `Unrecognized date ${JSON.stringify(value)}. Use YYYY-MM-DD (or YYYY-MM / MM/DD/YYYY).`,
  );
}

export function resolveDateRange({ preset = null, start = null, end = null, today = null } = {}) {
  const t = todayLocal(today);
  if (preset) {
    const rng = resolvePreset(preset, t);
    if (!["all", "everything"].includes(String(preset).trim().toLowerCase())) {
      return rng;
    }
  }

  let startD = start == null || start === "" ? null : typeof start === "string" ? parseDateArg(start) : iso(start);
  let endD = end == null || end === "" ? null : typeof end === "string" ? parseDateArg(end) : iso(end);
  if (typeof end === "string" && end.trim().length === 7 && end.trim()[4] === "-") {
    const parsed = parseIsoDate(endD);
    endD = monthEnd(parsed.year, parsed.month);
  }

  if (startD == null && endD == null) return dateRange(null, null, "all time");
  if (startD && endD && startD > endD) {
    throw new Error(`Start date ${startD} is after end date ${endD}`);
  }
  let label;
  if (startD && endD) label = `${startD} – ${endD}`;
  else if (startD) label = `from ${startD}`;
  else label = `through ${endD}`;
  return dateRange(startD, endD, label);
}
