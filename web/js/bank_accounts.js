/** Bank (checking / savings) statements: detection, masking, and signs.
 *
 * A statement is either a credit card's or a bank account's, and the two read
 * differently. A card export lists charges as positive amounts; a bank export
 * lists withdrawals and deposits, usually with a running balance after each
 * row, and the amount's sign means nothing until you know which convention the
 * bank used.
 *
 * Everything here is pure data — no DOM, no storage — so the parser, the
 * Python mirror and the tests can all share one answer. Mirrors
 * bank_accounts.py.
 *
 * Two rules this module exists to keep:
 *   - an account number is never carried further than its last four digits;
 *   - one internal sign convention: `out` is money leaving the account and is
 *     stored positive, `in` is money arriving and is stored negative, with the
 *     direction written on the row so nothing downstream has to re-derive it.
 */

export const CARD = "card";
export const BANK = "bank";
export const ACCOUNT_KINDS = [CARD, BANK];

/** Money leaving the account, and money arriving. */
export const OUT = "out";
export const IN = "in";

export const ACCOUNT_KIND_LABELS = { [CARD]: "Card", [BANK]: "Bank account" };

/** The one-line note the Statements page shows while bank spending is pending. */
export const BANK_SPENDING_NOTE =
  "Bank accounts are imported; spending from them is coming next.";

/** A card statement's own headers. These outrank the generic bank fallbacks. */
const CARD_HEADER_SIGNALS = [
  "appears on your statement",
  "card member",
  "cardholder",
  "card no",
  "card number",
];

/** "New Balance", "Previous Balance", "Balance Due" and friends are statement
 * summaries, not a per-row running balance, so they never mean a bank file. */
const SUMMARY_BALANCE = /(due|new|previous|prior|statement|minimum|available|credit limit|beginning|ending|opening|closing|carried)/;

/** Type-column words for money leaving the account. Payment counts as out on a
 * bank statement — it is the payment to a card, not money arriving. */
const OUT_TYPE_WORDS =
  /\b(debit|withdraw\w*|dr|payment|purchase|charge|fees?|checks?|cheque|atm|bill|pos|transfer to)\b/;

/** Type-column words for money arriving. */
const IN_TYPE_WORDS =
  /\b(credit|deposit\w*|cr|refund|interest|dividend|return|reversal|reimburse\w*|payroll|transfer from)\b/;

export function accountKindLabel(kind) {
  return ACCOUNT_KIND_LABELS[kind === BANK ? BANK : CARD];
}

/** True when a header names a running balance rather than a statement total. */
export function isBalanceHeader(value) {
  const low = String(value ?? "").toLowerCase().trim();
  if (!/\bbalance\b/.test(low)) return false;
  return !SUMMARY_BALANCE.test(low);
}

/**
 * Which way a bank's Type column says the money went.
 *
 * Returns "" for a type that names no direction ("Sale", "Transfer"), so the
 * caller falls back to the amount's own sign instead of guessing.
 */
export function directionFromType(value) {
  const text = String(value ?? "").toLowerCase().trim();
  if (!text) return "";
  // "Credit Card Payment" is money out, so the out words are tested first.
  if (OUT_TYPE_WORDS.test(text)) return OUT;
  if (IN_TYPE_WORDS.test(text)) return IN;
  return "";
}

/** The direction a signed amount already means: positive is out. */
export function directionForAmount(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value === 0) return "";
  return value > 0 ? OUT : IN;
}

/** The last four digits of an account or card number, and nothing else. */
export function maskAccountNumber(value) {
  const digits = String(value ?? "").replace(/\D+/g, "");
  return digits ? digits.slice(-4) : "";
}

/** The last four digits of the first row that has any. */
export function firstLast4(rows) {
  for (const row of rows || []) {
    const digits = maskAccountNumber(row?.card_last4);
    if (digits) return digits;
  }
  return "";
}

/**
 * A bank account's display name: the file's own name plus the last four digits,
 * so two accounts at the same bank stay apart. "Checking" + 3756 reads
 * "Checking ••3756". The visitor can rename it from Statements like a card.
 */
export function bankAccountName(base, last4) {
  const digits = maskAccountNumber(last4);
  let name = String(base ?? "").trim();
  if (!name || /^\d+$/.test(name)) name = "Bank account";
  if (!digits) return name;
  if (name.includes(digits)) return name;
  return `${name} ••${digits}`;
}

function headerLows(headers) {
  return (headers || [])
    .map((header) => String(header ?? "").toLowerCase().trim())
    .filter(Boolean);
}

function typeHeaderName(headers) {
  for (const header of headers || []) {
    const low = String(header ?? "").toLowerCase().trim();
    if (low === "type" || low === "transaction type" || low === "trans type") return header;
  }
  return null;
}

/**
 * Decide whether a file is a card statement or a bank account's.
 *
 * Order matters, strongest signal first: a per-row balance column, a
 * deposit/withdrawal pair, a Type column whose values actually say
 * debit/credit, then the header names themselves. A card statement's own
 * headers ("Appears On Your Statement As", "Card Member", "Card No.") keep a
 * card export a card even though it also has an account number.
 *
 * @param {object} options
 * @param {string[]} [options.headers]  the file's column names
 * @param {Array<object>} [options.rows]  parsed rows, for the Type column's values
 * @param {object} [options.columns]  a mapping's columns, when one already exists
 * @returns {{kind: "card"|"bank", reason: string}}
 */
export function detectAccountKind({ headers = [], rows = null, columns = null } = {}) {
  const lows = headerLows(headers);
  const hasPart = (part) => lows.some((low) => low.includes(part));

  if (columns?.balance) return { kind: BANK, reason: "balance column" };
  if (lows.some(isBalanceHeader)) return { kind: BANK, reason: "balance column" };

  if (hasPart("withdrawal") && (hasPart("deposit") || hasPart("credit"))) {
    return { kind: BANK, reason: "deposit and withdrawal columns" };
  }
  if (hasPart("money out") && hasPart("money in")) {
    return { kind: BANK, reason: "deposit and withdrawal columns" };
  }

  const typeHeader = typeHeaderName(headers);
  if (typeHeader && Array.isArray(rows) && rows.length) {
    const values = rows
      .map((row) => String(row?.[typeHeader] ?? "").trim())
      .filter(Boolean);
    const named = values.filter((value) => directionFromType(value)).length;
    // Most of the file has to say so; one odd row is not a bank account.
    if (named > 0 && named >= Math.ceil(values.length * 0.6)) {
      return { kind: BANK, reason: "debit/credit type column" };
    }
  }

  if (CARD_HEADER_SIGNALS.some((part) => hasPart(part))) {
    return { kind: CARD, reason: "card statement headers" };
  }
  if (lows.includes("trans. date") || (hasPart("post date") && hasPart("trans"))) {
    return { kind: CARD, reason: "card statement headers" };
  }

  if (hasPart("account number") && (hasPart("description") || hasPart("payee"))) {
    return { kind: BANK, reason: "bank header names" };
  }

  return { kind: CARD, reason: "default" };
}

/** True for a row imported from a bank account. */
export function isBankRow(row) {
  return String(row?.account_kind ?? "") === BANK;
}

/**
 * Only the rows that may count as spending.
 *
 * Until bank spending arrives in a later step, a bank account's rows are
 * imported, listed and covered but left out of every total. One helper so no
 * view can forget.
 */
export function spendingRows(rows) {
  return (rows || []).filter((row) => !isBankRow(row));
}

/* ---------- masking an account number before anything is stored ---------- */

function pickDelimiter(text) {
  const sample = String(text ?? "").split(/\r?\n/).slice(0, 40).join("\n");
  const tabs = (sample.match(/\t/g) || []).length;
  const semis = (sample.match(/;/g) || []).length;
  const commas = (sample.match(/,/g) || []).length;
  if (tabs > commas && tabs >= semis) return "\t";
  return semis > commas ? ";" : ",";
}

/** Cell spans for one CSV text, so a value can be replaced without rewriting
 * the rest of the file: quoting, spacing and line endings all survive. */
function scanCells(text, delimiter) {
  const rows = [];
  let row = [];
  let start = 0;
  let i = 0;
  let quoted = false;
  let valueStart = 0;
  let valueEnd = 0;
  // A cell's span is the value inside its quotes when it has them, so a masked
  // value keeps the quoting the file was written with. Leading and trailing
  // spaces stay outside it, which keeps a padded column padded.
  const push = (end) => {
    row.push({ start, end, raw: text.slice(start, end), valueStart, valueEnd });
  };
  const begin = (at) => {
    start = at;
    valueStart = at;
    valueEnd = at;
  };
  begin(0);
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          i += 2;
          continue;
        }
        quoted = false;
        valueEnd = i;
        i += 1;
        continue;
      }
      if (ch !== " " || valueEnd !== valueStart) valueEnd = i + 1;
      i += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      if (valueStart === valueEnd) valueStart = i + 1;
      valueEnd = i + 1;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      push(i);
      begin(i + 1);
      i += 1;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      push(i);
      rows.push(row);
      row = [];
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      begin(i);
      continue;
    }
    if (ch !== " " || valueEnd !== valueStart) valueEnd = i + 1;
    i += 1;
  }
  push(text.length);
  rows.push(row);
  return rows;
}

function unquote(raw) {
  const text = String(raw ?? "").trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/""/g, '"');
  }
  return text;
}

const ACCOUNT_HEADER = /account\s*(number|no\.?|#|num)/i;

/**
 * Replace every account number in a statement's text with its last four digits.
 *
 * Called on the way in, before the bytes are stored in the browser, so the
 * saved copy never holds a full number. It rewrites only the account-number
 * cells (and an "Account Number: …" line above the header), leaving every other
 * byte of the file alone, and it is idempotent: a file that is already masked
 * comes back unchanged.
 */
export function maskCsvAccountNumbers(text) {
  const src = String(text ?? "");
  if (!src) return src;
  const delimiter = pickDelimiter(src);
  const rows = scanCells(src, delimiter);
  const edits = [];

  let headerIdx = -1;
  let accountCol = -1;
  for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
    // A real header is a row of several column names. A line above it that
    // reads "Account Number: 62913756" is one cell, and is masked as preamble.
    if (rows[index].length < 2) continue;
    const col = rows[index].findIndex((cell) => ACCOUNT_HEADER.test(unquote(cell.raw)));
    if (col >= 0) {
      headerIdx = index;
      accountCol = col;
      break;
    }
  }

  if (headerIdx >= 0) {
    for (const cells of rows.slice(headerIdx + 1)) {
      const cell = cells[accountCol];
      if (!cell) continue;
      const digits = unquote(cell.raw).replace(/\D+/g, "");
      if (digits.length <= 4) continue;
      edits.push({ start: cell.valueStart, end: cell.valueEnd, text: digits.slice(-4) });
    }
  }

  // A bank sometimes puts the account number in a line above the header.
  const preambleEnd = headerIdx < 0 ? rows.length : headerIdx;
  for (let index = 0; index < preambleEnd; index += 1) {
    for (const cell of rows[index]) {
      if (!ACCOUNT_HEADER.test(unquote(cell.raw))) continue;
      const digits = unquote(cell.raw).replace(/\D+/g, "");
      if (digits.length <= 4) continue;
      const masked = unquote(cell.raw).replace(/\d+/g, digits.slice(-4));
      edits.push({ start: cell.valueStart, end: cell.valueEnd, text: masked });
    }
  }
  // The same line may sit in one cell while the header spans several, in which
  // case there is no preamble row before it: look at the header row too.
  if (headerIdx >= 0 && accountCol < 0) {
    for (const cell of rows[headerIdx]) {
      const digits = unquote(cell.raw).replace(/\D+/g, "");
      if (!ACCOUNT_HEADER.test(unquote(cell.raw)) || digits.length <= 4) continue;
      edits.push({
        start: cell.valueStart,
        end: cell.valueEnd,
        text: unquote(cell.raw).replace(/\d+/g, digits.slice(-4)),
      });
    }
  }

  if (!edits.length) return src;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    out += src.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + src.slice(cursor);
}
