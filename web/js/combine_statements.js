/** Combine and normalize statement rows. Mirrors combine_statements.py. */

export const OUTPUT_FIELDS = [
  "card",
  "card_last4",
  "transaction_date",
  "posted_date",
  "description",
  "amount",
  "category",
  "source_file",
];

export function dedupeKey(row) {
  return [
    row.card,
    row.card_last4,
    row.transaction_date,
    row.posted_date,
    String(row.description || "").trim().toLowerCase(),
    row.amount,
  ].join("\u0001");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function isoDate(year, month, day) {
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function expandYear(year) {
  if (year >= 100) return year;
  return year >= 69 ? 1900 + year : 2000 + year;
}

function tryFormats(value) {
  let m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = value.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    return isoDate(+m[3], +m[1], +m[2]) || isoDate(+m[3], +m[2], +m[1]);
  }
  m = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (m) return isoDate(expandYear(+m[3]), +m[1], +m[2]);
  m = value.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (m) return isoDate(+m[3], +m[1], +m[2]);
  return null;
}

function parseIsoLike(value) {
  const iso = value.replace(/Z$/, "+00:00");
  if (!(iso.includes("T") || (iso.length >= 10 && iso[4] === "-" && iso[7] === "-"))) {
    return null;
  }
  const slice = iso.includes("T") ? iso.slice(0, 19) : iso.slice(0, 10);
  const m = slice.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2}))?/);
  if (!m) return null;
  return isoDate(+m[1], +m[2], +m[3]);
}

export function parseDate(value) {
  value = String(value || "").trim();
  if (!value) return "";
  const iso = parseIsoLike(value);
  if (iso) return iso;
  const formatted = tryFormats(value);
  if (formatted) return formatted;
  for (const sep of ["T", " "]) {
    if (value.includes(sep)) {
      try {
        return parseDate(value.split(sep, 1)[0]);
      } catch {
        break;
      }
    }
  }
  throw new Error(`Unrecognized date format: ${JSON.stringify(value)}`);
}

export function parseMoney(value) {
  value = String(value || "").trim();
  if (!value) return null;
  value = value.replace(/\u2212/g, "-").replace(/\u2013/g, "-");
  let neg = false;
  if (value.startsWith("(") && value.endsWith(")")) {
    neg = true;
    value = value.slice(1, -1).trim();
  }
  value = value.replace(/\$/g, "").replace(/,/g, "");
  value = value.replace(/\s+/g, "");
  if (value.startsWith("+")) value = value.slice(1);
  if (value.startsWith("-")) {
    neg = true;
    value = value.slice(1);
  }
  if (!value) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  return neg ? -amount : amount;
}

export function formatAmount(value) {
  if (Math.abs(value) < 1e-7) value = 0;
  const rounded = Number(value.toFixed(2));
  const text = rounded.toFixed(2);
  return text === "-0.00" ? "0.00" : text;
}

export function inferCardFromFilename(path) {
  const name = String(path).split("/").pop().replace(/\.[^.]+$/, "").toLowerCase();
  const mapping = [
    ["quicksilver", "Quicksilver"],
    ["journey", "Journey"],
    ["discover", "Discover"],
    ["amex", "Amex"],
    ["american express", "Amex"],
  ];
  for (const [needle, label] of mapping) {
    if (name.includes(needle)) return label;
  }
  return null;
}

export function detectFormat(fieldnames) {
  const fields = new Set((fieldnames || []).map((f) => String(f).trim()));
  const has = (...names) => names.every((n) => fields.has(n));
  if (has("Transaction Date", "Posted Date", "Debit", "Credit")) return "capital_one";
  if (has("Trans. Date", "Post Date", "Amount")) return "discover";
  if (has("Date", "Description", "Amount")) return "amex";
  throw new Error(`Unknown CSV schema with columns: ${JSON.stringify([...fields].sort())}`);
}

export function isSpend(row) {
  return Number(row.amount) > 0;
}

/** Collapse exact repeat rows, ignoring which file they came from.

Kept for the Python parity fixture. Statement imports use the file-aware
``dedupeStatementFiles`` in dedupe.js so genuine repeats inside one file survive.
 */
export function dedupeTransactions(rows) {
  const seen = new Map();
  const unique = [];
  for (const row of rows) {
    const key = dedupeKey(row);
    if (seen.has(key)) {
      const idx = seen.get(key);
      const kept = unique[idx];
      if (!kept.category && row.category) {
        unique[idx] = { ...kept, category: row.category };
      }
      continue;
    }
    seen.set(key, unique.length);
    unique.push({ ...row });
  }
  unique.sort((a, b) => {
    const keys = ["transaction_date", "card", "description", "amount"];
    for (const key of keys) {
      if (a[key] < b[key]) return -1;
      if (a[key] > b[key]) return 1;
    }
    return 0;
  });
  return unique;
}
