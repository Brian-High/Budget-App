/** Flexible CSV import. Mirrors import_mapping.py for the static site. */

import {
  formatAmount,
  inferCardFromFilename,
  parseDate,
  parseMoney,
} from "./combine_statements.js";
import { decodeCsvBytes, parseCsv } from "./csv.js";
import { dedupeStatementFiles, dominantLabel, rowsSignature } from "./dedupe.js";
import {
  BANK,
  CARD,
  IN,
  OUT,
  bankAccountName,
  detectAccountKind,
  directionForAmount,
  directionFromType,
  firstLast4,
  isBalanceHeader,
  maskAccountNumber,
  maskCsvAccountNumbers,
} from "./bank_accounts.js";

export const KNOWN_CARDS = ["Amex", "Discover", "Journey", "Quicksilver"];

export const TARGET_FIELDS = [
  "transaction_date",
  "posted_date",
  "description",
  "amount",
  "debit",
  "credit",
  "category",
  "card_last4",
  // Bank statements only: the running balance after the row, and the column
  // whose values (Debit/Credit) say which way the money went.
  "balance",
  "direction",
];

export const NONE_LABEL = "— none —";

const VENMO_PAYBACK_EXCLUDE_MIN = 440.0;
const VENMO_PAYBACK_EXCLUDE_MAX = 550.0;

const FILENAME_NOISE = new Set([
  "export",
  "exports",
  "transaction",
  "transactions",
  "statement",
  "statements",
  "download",
  "activity",
  "recent",
  "last",
  "month",
  "months",
  "csv",
  "ofx",
  "qfx",
  "account",
  "accounts",
  "history",
]);

const CREDIT_TYPE_WORDS = ["credit", "payment", "refund", "deposit", "return"];

export function emptyColumns() {
  return Object.fromEntries(TARGET_FIELDS.map((k) => [k, null]));
}

export function fileMapping({
  card = "",
  amount_mode = "single",
  columns = emptyColumns(),
  spend_only = true,
  enabled = true,
  fingerprint = "",
  invert_amount = false,
  account_kind = CARD,
} = {}) {
  return {
    card,
    amount_mode,
    columns: { ...emptyColumns(), ...columns },
    spend_only,
    enabled,
    fingerprint,
    invert_amount,
    account_kind,
  };
}

function isVenmoSource(card = "", sourceFile = "") {
  return `${card} ${sourceFile}`.toLowerCase().includes("venmo");
}

export function shouldDropVenmoPayback(amount, { card = "", source_file = "" } = {}) {
  if (!isVenmoSource(card, source_file)) return false;
  if (amount >= 0) return false;
  const mag = Math.abs(amount);
  return mag >= VENMO_PAYBACK_EXCLUDE_MIN && mag <= VENMO_PAYBACK_EXCLUDE_MAX;
}

export function fingerprintHeaders(headers) {
  return (headers || [])
    .map((h) => String(h || "").trim())
    .filter(Boolean)
    .join("|");
}

function csvDelimiter(text) {
  const sample = String(text || "").split(/\r?\n/).slice(0, 40).join("\n");
  const tabs = (sample.match(/\t/g) || []).length;
  const semis = (sample.match(/;/g) || []).length;
  const commas = (sample.match(/,/g) || []).length;
  // Some bank exports (Capital One 360 among them) are tab-separated.
  if (tabs > commas && tabs >= semis) return "\t";
  return semis > commas ? ";" : ",";
}

function looksLikeHeader(cells) {
  const lows = cells.map((c) => String(c || "").toLowerCase().trim()).filter(Boolean);
  if (lows.length < 2) return false;
  const hasDate = lows.some((low) => low.includes("date") || low === "posted" || low === "posting");
  const hasAmount = lows.some(
    (low) =>
      !low.includes("balance") &&
      !low.includes("due") &&
      ["amount", "debit", "credit", "withdrawal", "deposit", "charge"].some((token) =>
        low.includes(token),
      ),
  );
  return hasDate && hasAmount;
}

/**
 * Trim the surrounding whitespace of one cell and nothing else.
 *
 * A tab-separated export aligns its columns with runs of spaces, so a cell's
 * own padding is not part of its value. A quoted cell keeps its inner spacing,
 * because a bank's description is written that way.
 */
function trimCell(value) {
  return String(value ?? "").trim();
}

export function readStatementDicts(text) {
  const delimiter = csvDelimiter(text);
  const table = parseCsv(text, delimiter);
  let start = 0;
  while (start < table.length && !table[start].some((cell) => String(cell || "").trim())) {
    start += 1;
  }
  if (start >= table.length) return [[], []];

  let headerIdx = start;
  const limit = Math.min(table.length, start + 30);
  for (let index = start; index < limit; index += 1) {
    if (looksLikeHeader(table[index].map((cell) => trimCell(cell)))) {
      headerIdx = index;
      break;
    }
  }

  const headerCells = table[headerIdx].map((cell) => trimCell(cell));
  const headers = headerCells.filter(Boolean);
  const rows = [];
  for (const raw of table.slice(headerIdx + 1)) {
    if (!raw.some((cell) => String(cell || "").trim())) continue;
    const item = {};
    headerCells.forEach((header, index) => {
      if (!header) return;
      item[header] = index < raw.length ? trimCell(raw[index]) : "";
    });
    rows.push(item);
  }
  return [headers, rows];
}

function headerPairs(headers) {
  return headers.filter((h) => h && String(h).trim()).map((h) => [h, String(h).toLowerCase().trim()]);
}

function firstHeader(pairs, pred) {
  for (const [header, low] of pairs) {
    if (pred(low)) return header;
  }
  return null;
}

function isTransactionDate(low) {
  if (low.includes("balance") || low.includes("due") || low.includes("post")) return false;
  if ((low.includes("trans") && low.includes("date")) || low.includes("booking")) return true;
  if (["date", "purchase date", "transaction date", "trans date", "trans. date"].includes(low)) {
    return true;
  }
  return low.endsWith(" date");
}

function isPostedDate(low) {
  if (["posted", "post date", "posted date", "posting date"].includes(low)) return true;
  return low.includes("post") && low.includes("date");
}

function findAmountPair(pairs) {
  const specs = [
    ["debit", "credit"],
    ["withdrawal", "deposit"],
    ["money out", "money in"],
  ];
  for (const [spendWord, paymentWord] of specs) {
    const spend = firstHeader(pairs, (low) => low.includes(spendWord) && !low.includes("balance"));
    const payment = firstHeader(
      pairs,
      (low) =>
        low.includes(paymentWord) && !low.includes("balance") && !low.includes("credit card"),
    );
    if (spend && payment) return [spend, payment];
  }
  return [null, null];
}

export function suggestColumns(headers) {
  const cols = emptyColumns();
  const pairs = headerPairs(headers);
  const [spendCol, paymentCol] = findAmountPair(pairs);
  let amountMode;
  if (spendCol || paymentCol) {
    amountMode = "debit_credit";
    cols.debit = spendCol;
    cols.credit = paymentCol;
  } else {
    amountMode = "single";
    let amount = firstHeader(
      pairs,
      (low) => !low.includes("balance") && /\bamount\b/.test(low),
    );
    if (amount == null) {
      amount = firstHeader(
        pairs,
        (low) => !low.includes("balance") && !low.includes("due") && /\bcharges?\b/.test(low),
      );
    }
    cols.amount = amount;
  }

  let trans = firstHeader(pairs, isTransactionDate);
  let posted = firstHeader(pairs, isPostedDate);
  if (trans == null) {
    trans = posted;
    posted = null;
  } else if (trans === posted) {
    posted = null;
  }
  cols.transaction_date = trans;
  cols.posted_date = posted;

  const descriptionTests = [
    (low) => low.includes("description"),
    (low) => low.includes("merchant"),
    (low) => low.includes("memo") || low.includes("payee"),
    (low) => low.includes("narrative"),
    (low) => low.includes("appears on your statement"),
    (low) => low === "details",
    (low) =>
      (low === "name" || low.endsWith(" name")) &&
      !low.includes("cardholder") &&
      !low.includes("account"),
  ];
  for (const test of descriptionTests) {
    const found = firstHeader(pairs, test);
    if (found) {
      cols.description = found;
      break;
    }
  }

  cols.category = firstHeader(pairs, (low) => low.includes("categor"));
  cols.card_last4 = firstHeader(
    pairs,
    (low) =>
      low.includes("account number") ||
      low.includes("card no") ||
      low.includes("card number") ||
      (low.includes("card") && ["no", "number", "last", "num"].some((token) => low.includes(token))),
  );
  // A running balance is what makes a bank file a bank file, so it is found
  // here too; a statement total ("Balance Due") is not one.
  cols.balance = firstHeader(pairs, isBalanceHeader);
  cols.direction = firstHeader(pairs, (low) => low === "type" || low === "transaction type");
  return [amountMode, cols];
}

export function mappingIsComplete(mapping) {
  const cols = mapping.columns || {};
  if (!cols.transaction_date || !cols.description) return false;
  if (mapping.amount_mode === "single") return Boolean(cols.amount);
  if (mapping.amount_mode === "debit_credit") return Boolean(cols.debit || cols.credit);
  return false;
}

function col(raw, name) {
  if (!name) return "";
  return String(raw[name] || "").trim();
}

export function accountNameFromFilename(filename) {
  let text = String(filename || "").split("/").pop().replace(/\.[^.]+$/, "");
  text = text.replace(/[_-]+/g, " ");
  text = text.replace(/([a-z])([A-Z])/g, "$1 $2");
  text = text.replace(/([A-Za-z])(\d)/g, "$1 $2");
  text = text.replace(/(\d)([A-Za-z])/g, "$1 $2");
  text = text.replace(/\b20\d{2}(?:\d{4})?\b/g, " ");
  text = text.replace(/\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/g, " ");
  const words = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (/^\d+$/.test(word) || FILENAME_NOISE.has(word.toLowerCase())) continue;
    words.push(word);
  }
  if (!words.length) return null;
  const name = words.join(" ");
  if (name === name.toLowerCase()) {
    return name.replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
  return name;
}

function headerLows(headers) {
  return (headers || []).map((header) => String(header || "").toLowerCase().trim()).filter(Boolean);
}

function titlePreamble(text) {
  const lines = String(text || "").split(/\r?\n/);
  const kept = [];
  for (const line of lines.slice(0, 30)) {
    const cells = line.split(",").map((cell) => cell.trim());
    if (looksLikeHeader(cells)) break;
    kept.push(line);
  }
  return kept.join("\n").toLowerCase();
}

export function inferAccountFromHeaders(headers, text = "") {
  const lows = headerLows(headers);
  const has = (name) => lows.includes(name);
  const hasPart = (part) => lows.some((header) => header.includes(part));

  if (
    hasPart("appears on your statement") ||
    has("card member") ||
    has("account #") ||
    has("account#")
  ) {
    return "Amex";
  }
  if (has("trans. date") && has("post date")) return "Discover";
  if (
    (has("card no.") || has("card no") || has("card number") || hasPart("card no")) &&
    (has("debit") || has("credit") || hasPart("debit") || hasPart("credit"))
  ) {
    return "Capital One";
  }
  if (has("transaction date") && has("post date") && has("type") && has("memo")) {
    return "Chase";
  }
  if (
    has("date") &&
    has("description") &&
    has("amount") &&
    !has("trans. date") &&
    !has("transaction date")
  ) {
    return "Amex";
  }

  const blob = titlePreamble(text);
  if (blob.includes("american express") || /\bamex\b/.test(blob)) return "Amex";
  if (blob.includes("discover")) return "Discover";
  if (blob.includes("capital one")) return "Capital One";
  if (/\bchase\b/.test(blob)) return "Chase";
  return null;
}

export function accountNameForFile(filename, headers, text = "") {
  return accountNameFromFilename(filename) || inferAccountFromHeaders(headers, text) || null;
}

export function describeColumns(mapping) {
  const labels = [
    ["transaction_date", "date"],
    ["posted_date", "posted"],
    ["description", "description"],
    ["amount", "amount"],
    ["debit", "debit"],
    ["credit", "credit"],
    ["category", "category"],
    ["card_last4", "last 4"],
    ["balance", "balance"],
    ["direction", "type"],
  ];
  const parts = labels
    .filter(([key]) => mapping.columns?.[key])
    .map(([key, label]) => `${mapping.columns[key]} → ${label}`);
  if (mapping.invert_amount) parts.push("sign flipped");
  return parts.join(", ");
}

function guessMapping(headers, filename, text = "", accountKind = CARD) {
  const [amountMode, columns] = suggestColumns(headers);
  const bank = accountKind === BANK;
  return fileMapping({
    card: accountNameForFile(filename, headers, text) || "",
    amount_mode: amountMode,
    columns,
    // A bank statement keeps its deposits, so "spend only" would drop half of it.
    spend_only: bank ? false : true,
    invert_amount: false,
    account_kind: bank ? BANK : CARD,
  });
}

function typeColumn(headers) {
  for (const header of headers) {
    const low = String(header).toLowerCase().trim();
    if (low === "type" || low === "transaction type") return header;
  }
  return null;
}

function negateUnsignedCredits(rows, headers, amountCol) {
  if (!amountCol) return rows;
  const typeCol = typeColumn(headers);
  if (typeCol == null) return rows;
  const amounts = rows
    .map((row) => parseMoney(col(row, amountCol)))
    .filter((parsed) => parsed != null);
  if (!amounts.length || amounts.some((amount) => amount < 0)) return rows;
  const types = new Set(rows.map((row) => String(row[typeCol] || "").trim().toLowerCase()));
  const hasCredit = [...types].some((value) => CREDIT_TYPE_WORDS.some((word) => value.includes(word)));
  const hasSpend = [...types].some(
    (value) => value && !CREDIT_TYPE_WORDS.some((word) => value.includes(word)),
  );
  if (!hasCredit || !hasSpend) return rows;
  return rows.map((row) => {
    const value = String(row[typeCol] || "").toLowerCase();
    if (CREDIT_TYPE_WORDS.some((word) => value.includes(word))) {
      const amount = parseMoney(col(row, amountCol));
      if (amount != null && amount > 0) {
        return { ...row, [amountCol]: formatAmount(-amount) };
      }
    }
    return row;
  });
}

function mostlyNegative(rows) {
  const positive = rows.filter((row) => Number(row.amount) > 0).length;
  const negative = rows.filter((row) => Number(row.amount) < 0).length;
  return negative > positive;
}

function rowToTransaction(raw, mapping, sourceFile) {
  const cols = mapping.columns;
  const dateRaw = col(raw, cols.transaction_date);
  if (!dateRaw) return null;
  let transactionDate;
  try {
    transactionDate = parseDate(dateRaw);
  } catch {
    return null;
  }

  const postedRaw = col(raw, cols.posted_date);
  let postedDate = "";
  if (postedRaw) {
    try {
      postedDate = parseDate(postedRaw);
    } catch {
      postedDate = "";
    }
  }

  const description = col(raw, cols.description).replace(/\s+/g, " ");
  if (!description) return null;

  // The type column's own words ("Debit", "Deposit") say which way the money
  // went, so a signed amount is read in that light: -20 in a Debit row is still
  // money out. Read before the amount, because it decides how to read it.
  const typeDirection = cols.direction ? directionFromType(col(raw, cols.direction)) : "";

  let amount;
  let debitValue = null;
  let creditValue = null;
  if (mapping.amount_mode === "debit_credit") {
    const debit = parseMoney(col(raw, cols.debit));
    const credit = parseMoney(col(raw, cols.credit));
    debitValue = debit;
    creditValue = credit;
    if (debit != null && credit != null) amount = debit - credit;
    else if (debit != null) amount = debit;
    else if (credit != null) amount = -credit;
    else return null;
  } else {
    amount = parseMoney(col(raw, cols.amount));
    if (amount == null) return null;
  }

  if (mapping.invert_amount) amount = -amount;

  const bank = mapping.account_kind === BANK;
  const balance = bank && cols.balance ? parseMoney(col(raw, cols.balance)) : null;

  // Debit and credit columns carry the direction themselves, whatever the sign
  // they were written with. A single amount column gets its direction from the
  // type column when there is one, otherwise from the amount's own sign, which
  // is already card convention: positive is money out.
  let direction;
  if (mapping.amount_mode === "debit_credit" && bank) {
    if (debitValue != null && (creditValue == null || Math.abs(debitValue) >= Math.abs(creditValue))) {
      direction = OUT;
    } else if (creditValue != null) {
      direction = IN;
    }
  }
  if (!direction) direction = typeDirection;
  if (!direction) direction = directionForAmount(amount);

  // One internal sign convention: out positive, in negative. A bank's type
  // column or its debit/credit columns can disagree with the amount's sign, so
  // the direction is what the amount is rebuilt from. A card statement is left
  // exactly as it was parsed, because its own sign is already the convention.
  if (bank) {
    if (direction === OUT) amount = Math.abs(amount);
    else if (direction === IN) amount = -Math.abs(amount);
  }

  const tx = {
    card: String(mapping.card || "").trim() || "Unknown",
    card_last4: maskAccountNumber(col(raw, cols.card_last4)),
    transaction_date: transactionDate,
    posted_date: postedDate,
    description,
    amount: formatAmount(amount),
    category: col(raw, cols.category),
    source_file: sourceFile,
  };
  if (bank) {
    tx.account_kind = BANK;
    tx.direction = direction || OUT;
    if (balance != null) tx.balance = formatAmount(balance);
  }
  return tx;
}

export function parseDictsWithMapping(
  rawRows,
  mapping,
  sourceFile,
  { limit = null, applySpendOnly = null, dropVenmoPaybacks = true } = {},
) {
  const spendOnly = applySpendOnly == null ? mapping.spend_only : applySpendOnly;
  const stats = { read: 0, parsed: 0, skipped: 0, spend_filtered: 0 };
  const rows = [];

  for (const raw of rawRows) {
    if (limit != null && stats.read >= limit) break;
    if (!Object.values(raw).some((v) => String(v || "").trim())) continue;
    stats.read += 1;
    const normalized = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k == null) continue;
      normalized[typeof k === "string" ? k.trim() : k] = v;
    }
    let tx;
    try {
      tx = rowToTransaction(normalized, mapping, sourceFile);
    } catch {
      stats.skipped += 1;
      continue;
    }
    if (tx == null) {
      stats.skipped += 1;
      continue;
    }
    if (
      dropVenmoPaybacks &&
      shouldDropVenmoPayback(Number(tx.amount), { card: tx.card, source_file: sourceFile })
    ) {
      stats.skipped += 1;
      continue;
    }
    stats.parsed += 1;
    if (spendOnly && Number(tx.amount) <= 0) {
      stats.spend_filtered += 1;
      continue;
    }
    rows.push(tx);
  }
  return [rows, stats];
}

function labelRows(rows, { filename, headers, text, last4Names }) {
  const named = accountNameForFile(filename, headers, text);
  return rows.map((row) => {
    const last4 = maskAccountNumber(row.card_last4);
    let card;
    if (named) card = named;
    else if (last4 && last4Names[last4]) card = last4Names[last4];
    else if (last4) card = last4;
    else card = "Account";
    return { ...row, card_last4: last4, card };
  });
}

function parseGuess(rows, headers, mapping, sourceFile) {
  const bank = mapping.account_kind === BANK;
  let prepared = rows;
  if (!bank && mapping.amount_mode === "single") {
    prepared = negateUnsignedCredits(rows, headers, mapping.columns.amount);
  }
  // A bank statement is imported whole: the deposits are half the point of it,
  // and the direction on each row is what says which is which.
  const spendOnly = bank ? false : undefined;
  let [parsed] = parseDictsWithMapping(prepared, mapping, sourceFile, {
    applySpendOnly: spendOnly ?? false,
    dropVenmoPaybacks: false,
  });
  // A card file whose purchases are written as negatives is flipped as a whole.
  // A bank file's sign is per row (a deposit next to a withdrawal), so its
  // direction already handles it and flipping would invert the deposits.
  if (!bank && mapping.amount_mode === "single" && mostlyNegative(parsed)) {
    mapping = { ...mapping, invert_amount: true };
    [parsed] = parseDictsWithMapping(prepared, mapping, sourceFile, {
      applySpendOnly: false,
      dropVenmoPaybacks: false,
    });
  }
  // Credits stay. A refund is part of the month it landed in: dropping it
  // leaves a $42 purchase and its $42 return reading as $42 of spending.
  // Payments and transfers are handled by the "not spending" prompt instead,
  // where the visitor can see them and change their mind.
  return [parsed, mapping];
}

export function importStatementFiles(files, overrides = {}) {
  const reports = [];
  const autoParsed = [];
  const manualFiles = [];

  for (const [name, data] of files) {
    let headers;
    let dicts;
    let text = "";
    try {
      // Masked before anything else touches the file: the last four digits are
      // all that is parsed, and all that the saved copy will hold.
      text = maskCsvAccountNumbers(
        typeof data === "string" ? data.replace(/^\uFEFF/, "") : decodeCsvBytes(data),
      );
      [headers, dicts] = readStatementDicts(text);
    } catch (exc) {
      reports.push({
        name,
        status: "error",
        accounts: [],
        rows_kept: 0,
        headers: [],
        message: String(exc.message || exc),
        manual: false,
        columns_used: "",
        mapping: null,
      });
      continue;
    }

    const nonempty = dicts.filter((row) =>
      Object.values(row).some((v) => String(v || "").trim()),
    );
    if (!nonempty.length) {
      reports.push({
        name,
        status: "empty",
        accounts: [],
        rows_kept: 0,
        headers,
        message: "No transactions in this file.",
        manual: false,
        columns_used: "",
        mapping: null,
      });
      continue;
    }

    const override = overrides[name];
    if (override && mappingIsComplete(override)) {
      let [parsed] = parseDictsWithMapping(nonempty, override, name, {
        dropVenmoPaybacks: false,
        applySpendOnly: override.account_kind === BANK ? false : null,
      });
      const account =
        String(override.card || "").trim() ||
        (override.account_kind === BANK
          ? bankAccountName(accountNameForFile(name, headers, text), firstLast4(parsed))
          : "Account");
      parsed = parsed.map((row) => ({ ...row, card: account }));
      // No report here: parsedFiles below reports every recognised file once,
      // manual or guessed. Pushing one here too listed the file twice, which
      // showed up as a duplicate row after renaming a card and as a duplicate
      // bar on the coverage timeline.
      manualFiles.push({ name, rows: parsed, label: account, explicit: true, headers, mapping: override });
      continue;
    }

    // Which kind of statement this is decides how the amount is read, so it is
    // worked out before the columns are turned into a mapping.
    const { kind } = detectAccountKind({ headers, rows: nonempty });
    let guess = guessMapping(headers, name, text, kind);
    if (!mappingIsComplete(guess)) {
      reports.push({
        name,
        status: "unrecognized",
        accounts: [],
        rows_kept: 0,
        headers,
        message: "Choose which column is the date, the description, and the amount.",
        manual: false,
        columns_used: describeColumns(guess),
        mapping: guess,
      });
      continue;
    }

    let kept;
    [kept, guess] = parseGuess(nonempty, headers, guess, name);
    if (!kept.length) {
      reports.push({
        name,
        status: "unrecognized",
        accounts: [],
        rows_kept: 0,
        headers,
        message:
          guess.account_kind === BANK
            ? "No transactions were found with this guess. Choose the date, description, and amount columns."
            : "No spending was found with this guess. Choose the date, description, and amount columns.",
        manual: false,
        columns_used: describeColumns(guess),
        mapping: guess,
      });
      continue;
    }
    autoParsed.push({ name, rows: kept, mapping: guess, headers, text });
  }

  const last4Names = {};
  for (const file of autoParsed) {
    const named = accountNameForFile(file.name, file.headers, file.text);
    if (!named) continue;
    for (const row of file.rows) {
      const last4 = String(row.card_last4 || "").trim();
      if (last4 && !(last4 in last4Names)) last4Names[last4] = named;
    }
  }

  const parsedFiles = [
    ...autoParsed.map((file) => {
      const bank = file.mapping.account_kind === BANK;
      const base = accountNameForFile(file.name, file.headers, file.text);
      // A bank account is named like a card, plus its last four digits, so two
      // accounts at the same bank never share one label.
      const label = bank
        ? bankAccountName(base, firstLast4(file.rows))
        : base || dominantLabel(file.rows) || "Account";
      return {
        name: file.name,
        rows: bank
          ? file.rows.map((row) => ({ ...row, card: label }))
          : labelRows(file.rows, {
              filename: file.name,
              headers: file.headers,
              text: file.text,
              last4Names,
            }),
        label,
        explicit: false,
        headers: file.headers,
        mapping: file.mapping,
      };
    }),
    ...manualFiles.map((file) => ({
      name: file.name,
      rows: file.rows,
      label: file.label,
      explicit: true,
      headers: file.headers,
      mapping: file.mapping,
    })),
  ];

  for (const file of parsedFiles) {
    reports.push({
      name: file.name,
      status: "recognized",
      accounts: [...new Set(file.rows.map((row) => row.card))].sort(),
      rows_kept: file.rows.length,
      headers: file.headers,
      message: "",
      manual: file.explicit,
      columns_used: describeColumns(file.mapping),
      mapping: file.mapping,
      account_kind: file.mapping.account_kind === BANK ? BANK : CARD,
      account_last4: firstLast4(file.rows),
    });
  }

  const order = Object.fromEntries(files.map(([fileName], index) => [fileName, index]));
  reports.sort((a, b) => (order[a.name] ?? files.length) - (order[b.name] ?? files.length));

  const deduped = dedupeStatementFiles(parsedFiles);
  const perFile = new Map(deduped.files.map((file) => [file.name, file]));
  for (const report of reports) {
    const info = perFile.get(report.name);
    if (!info || report.status !== "recognized") continue;
    report.accounts = info.accounts.length ? info.accounts : report.accounts;
    report.rows_kept = info.kept;
    report.duplicate_rows = info.skipped;
    report.duplicate_of = info.duplicate_of;
    report.redundant = info.redundant;
    const source = parsedFiles.find((file) => file.name === report.name);
    report.rows_signature = rowsSignature(source?.rows || []);
    // Every date the file mentions, so the Statements coverage timeline can
    // show what this file actually spans. Includes rows another file won the
    // dedupe for: the point is the dates the statement covers, not the rows
    // that survived.
    report.dates = (source?.rows || [])
      .map((row) => String(row.transaction_date || "").slice(0, 10))
      .filter(Boolean)
      .sort();
  }

  const allRows = parsedFiles.reduce((sum, file) => sum + file.rows.length, 0);
  const stats = {
    files: files.length,
    recognized: reports.filter((r) => r.status === "recognized").length,
    unrecognized: reports.filter((r) => r.status === "unrecognized").length,
    empty: reports.filter((r) => r.status === "empty").length,
    errors: reports.filter((r) => r.status === "error").length,
    rows_kept: allRows,
    duplicates_removed: allRows - deduped.transactions.length,
    redundant_files: deduped.files.filter((file) => file.redundant).length,
    final: deduped.transactions.length,
  };
  return { transactions: deduped.transactions, reports, stats };
}

export { inferCardFromFilename };
