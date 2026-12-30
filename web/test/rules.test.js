import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parseDate, parseMoney } from "../js/combine_statements.js";
import { resolvePreset } from "../js/date_ranges.js";
import {
  importStatementFiles,
  mappingIsComplete,
  readStatementDicts,
  shouldDropVenmoPayback,
  suggestColumns,
} from "../js/import_mapping.js";
import { loadRules, matchMerchantRule, setRules } from "../js/merchant_rules.js";
import { CORE_CATEGORIES, loadTransactions, normalizeCategory } from "../js/plot_categories.js";
import { movingAverage } from "../js/plot_spending.js";
import { decodeCsvBytes, parseCsv } from "../js/csv.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

test("CSV parser keeps quoted commas", () => {
  const rows = parseCsv('Date,Description,Amount\n01/02/2026,"Shop, Inc",12.34\n');
  assert.deepEqual(rows[1], ["01/02/2026", "Shop, Inc", "12.34"]);
});

test("statement reader skips a title row above the header", () => {
  const text = "Account export\n\nDate,Description,Amount\n01/02/2026,CAFE,4.50\n";
  const [headers, rows] = readStatementDicts(text);
  assert.deepEqual(headers, ["Date", "Description", "Amount"]);
  assert.equal(rows[0].Description, "CAFE");
});

test("first matching merchant rule wins", () => {
  assert.equal(matchMerchantRule("COSTCO GAS #12"), "Gas");
  assert.equal(matchMerchantRule("COSTCO WHSE"), "Groceries");
  assert.equal(matchMerchantRule("SHELL OIL 1"), "Gas");
  assert.equal(matchMerchantRule("no match here"), null);
});

test("bank labels normalize into shared groups", () => {
  assert.equal(normalizeCategory("Dining"), "Restaurant");
  assert.equal(normalizeCategory("Gasoline"), "Gas");
  assert.equal(normalizeCategory("Merchandise-Groceries"), "Groceries");
  assert.deepEqual(CORE_CATEGORIES, ["Gas", "Groceries", "Restaurant"]);
});

test("date presets use an inclusive window", () => {
  const last3 = resolvePreset("last_3_months", "2026-12-24");
  assert.equal(last3.start, "2026-10-01");
  assert.equal(last3.end, "2026-12-24");
  assert.equal(last3.containsIso("2026-10-01"), true);
  assert.equal(last3.containsIso("2026-09-30"), false);
});

test("unrecognized files ask for a mapping", () => {
  const result = importStatementFiles([["notes.csv", "Hello,World\n1,2\n"]]);
  assert.equal(result.reports[0].status, "unrecognized");
  assert.equal(mappingIsComplete(result.reports[0].mapping), false);
});

test("import keeps credits so a refund reduces its month", () => {
  const csv = [
    "Date,Description,Amount,Category",
    "01/02/2026,CHIPOTLE,12.00,Dining",
    "01/03/2026,PAYMENT,-40.00,Payments",
  ].join("\n");
  const result = importStatementFiles([["2026 Amex.csv", csv]]);
  assert.equal(result.transactions.length, 2);
  assert.equal(result.transactions[0].description, "CHIPOTLE");
  // The payment is still in the data; the "not spending" prompt is what takes
  // it out of the totals, and that is a decision the visitor can undo.
  const payment = result.transactions.find((row) => row.description === "PAYMENT");
  assert.equal(payment.amount, "-40.00");
});

test("a refund and its purchase net out in the month total", () => {
  const csv = [
    "Date,Description,Amount,Category",
    "03/02/2026,AMAZON MARKETPLACE,42.00,Merchandise",
    "03/09/2026,AMAZON RETURN,-42.00,Merchandise",
    "03/10/2026,STARBUCKS,5.00,Dining",
  ].join("\n");
  const imported = importStatementFiles([["2026 Amex.csv", csv]]);
  assert.equal(imported.transactions.length, 3);
  const loaded = loadTransactions({ rows: imported.transactions, useMerchantRules: true });
  const total = loaded.reduce((sum, row) => sum + row.amount, 0);
  assert.equal(total, 5);
});

test("Venmo payback band is detected after invert", () => {
  assert.equal(shouldDropVenmoPayback(-500, { card: "Venmo" }), true);
  assert.equal(shouldDropVenmoPayback(-500, { card: "Amex" }), false);
  assert.equal(shouldDropVenmoPayback(500, { card: "Venmo" }), false);
});

test("moving average waits for a full window", () => {
  assert.deepEqual(movingAverage([10, 20, 30, 40], 3), [null, null, 20, 30]);
});

test("loadTransactions applies merchant rules over bank labels", () => {
  const rows = loadTransactions({
    rows: [
      {
        card: "Amex",
        transaction_date: "2026-04-02",
        description: "COSTCO WHSE",
        amount: "40.00",
        category: "Merchandise",
      },
    ],
    normalize: true,
    useMerchantRules: true,
    dropVenmoPaybacks: false,
  });
  assert.equal(rows[0].category, "Groceries");
});

test("column guess finds debit and credit pairs", () => {
  const [mode, cols] = suggestColumns(["Transaction Date", "Description", "Debit", "Credit"]);
  assert.equal(mode, "debit_credit");
  assert.equal(cols.debit, "Debit");
  assert.equal(cols.credit, "Credit");
});

test("date and money parsers handle bank punctuation", () => {
  assert.equal(parseDate("04/01/24"), "2024-04-01");
  assert.equal(parseMoney("$1,234.56"), 1234.56);
});

test("utf-8 BOM is stripped when decoding", () => {
  const bytes = new TextEncoder().encode("\uFEFFDate,Amount\n");
  assert.equal(decodeCsvBytes(bytes).startsWith("Date"), true);
});
