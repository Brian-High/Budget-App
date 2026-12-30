import assert from "node:assert/strict";
import test from "node:test";

import {
  dedupeStatementFiles,
  dominantLabel,
  groupStatementFiles,
  rowsOverlapCount,
  rowsSignature,
  transactionMatchKey,
} from "../js/dedupe.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { applyIncomingUploads, dropDuplicateContentFiles } from "../js/sample_guard.js";

const CAPITAL_ONE_HEADER = "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit";

function capitalOneCsv(rows) {
  return [
    CAPITAL_ONE_HEADER,
    ...rows.map((row) => `${row.date},${row.posted || row.date},${row.last4 || "4412"},${row.description},${row.category || "Merchandise"},${row.amount},`),
    "",
  ].join("\n");
}

function bytes(text) {
  return new TextEncoder().encode(text);
}

/** One month of Quicksilver activity, as a Capital One export would write it. */
const QUICKSILVER_MARCH = [
  { date: "2026-03-02", description: "TRADER JOE'S #512", amount: "56.90", category: "Merchandise" },
  { date: "2026-03-05", description: "NETFLIX.COM", amount: "18.94", category: "Other Services" },
  { date: "2026-03-11", description: "SHELL OIL 57443", amount: "48.12", category: "Gas/Automotive" },
  { date: "2026-03-28", description: "DRAGON SUSHI", amount: "40.94", category: "Dining" },
  { date: "2026-03-31", description: "APPLE.COM/BILL", amount: "20.17", category: "Other Services" },
  { date: "2026-03-31", description: "USPS PO 3401450106", amount: "16.24", category: "Merchandise" },
];

function quicksilverNamed() {
  return ["Quicksilver.csv", capitalOneCsv(QUICKSILVER_MARCH)];
}

function genericDownload() {
  // The same statement saved under a generic name, which PR #6 labels from the
  // Capital One headers instead of the filename.
  return ["2026-03-31_transaction_download.csv", capitalOneCsv(QUICKSILVER_MARCH)];
}

test("overlapping Capital One and Quicksilver exports count each charge once", () => {
  const [firstName, firstText] = quicksilverNamed();
  const [secondName, secondText] = genericDownload();
  const result = importStatementFiles([
    [firstName, firstText],
    [secondName, secondText],
  ]);

  assert.equal(result.stats.final, QUICKSILVER_MARCH.length);
  assert.equal(result.stats.duplicates_removed, QUICKSILVER_MARCH.length);

  // One consistent label, and the specific card name wins over the issuer.
  const cards = new Set(result.transactions.map((row) => row.card));
  assert.deepEqual([...cards], ["Quicksilver"]);

  const dragon = result.transactions.filter((row) => row.description === "DRAGON SUSHI");
  assert.equal(dragon.length, 1);
  assert.equal(dragon[0].card, "Quicksilver");

  const byName = Object.fromEntries(result.reports.map((report) => [report.name, report]));
  assert.equal(byName[firstName].duplicate_rows, 0);
  assert.equal(byName[secondName].duplicate_rows, QUICKSILVER_MARCH.length);
  assert.equal(byName[secondName].duplicate_of, firstName);
  assert.equal(byName[secondName].redundant, true);
  assert.deepEqual(byName[secondName].accounts, ["Quicksilver"]);
});

test("three copies of one export still count each charge once", () => {
  const text = capitalOneCsv(QUICKSILVER_MARCH);
  const result = importStatementFiles([
    ["Quicksilver.csv", text],
    ["2026-03_transaction_download.csv", text],
    ["Quicksilver copy.csv", text],
  ]);
  assert.equal(result.stats.final, QUICKSILVER_MARCH.length);
  const byName = Object.fromEntries(result.reports.map((report) => [report.name, report]));
  assert.equal(byName["Quicksilver.csv"].duplicate_rows, 0);
  assert.equal(byName["2026-03_transaction_download.csv"].duplicate_rows, QUICKSILVER_MARCH.length);
  assert.equal(byName["Quicksilver copy.csv"].duplicate_rows, QUICKSILVER_MARCH.length);
  assert.equal(result.transactions.every((row) => row.card === "Quicksilver"), true);
});

test("identical charges inside one file are all kept", () => {
  const rows = [
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00" },
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00" },
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00" },
  ];
  const result = importStatementFiles([["Quicksilver.csv", capitalOneCsv(rows)]]);
  assert.equal(result.transactions.length, 3);
  assert.equal(result.stats.duplicates_removed, 0);
});

test("a repeated charge keeps the extra copies from the file that has more", () => {
  // One $5 coffee in the monthly file, three in the full-year file: all three
  // coffees are real charges, so the pair only cancels one copy of each.
  const monthly = capitalOneCsv([
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00" },
    { date: "2026-03-06", description: "GROCERY MART", amount: "31.10" },
  ]);
  const yearly = capitalOneCsv([
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00" },
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00" },
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00" },
    { date: "2026-03-06", description: "GROCERY MART", amount: "31.10" },
  ]);
  const result = importStatementFiles([
    ["Quicksilver.csv", monthly],
    ["Quicksilver 2026.csv", yearly],
  ]);
  assert.equal(result.transactions.length, 4);
  assert.equal(result.transactions.filter((row) => row.description === "COFFEE SHOP").length, 3);
  assert.equal(result.transactions.filter((row) => row.description === "GROCERY MART").length, 1);
});

test("a full-year export plus a monthly export of one card count once", () => {
  const yearRows = [];
  for (let month = 1; month <= 12; month += 1) {
    const mm = String(month).padStart(2, "0");
    for (let day = 2; day <= 12; day += 5) {
      yearRows.push({
        date: `2026-${mm}-${String(day).padStart(2, "0")}`,
        description: `MERCHANT ${month}-${day}`,
        amount: `${10 + month + day}.25`,
      });
    }
  }
  const marchRows = yearRows.filter((row) => row.date.startsWith("2026-03"));
  const result = importStatementFiles([
    ["Quicksilver 2026.csv", capitalOneCsv(yearRows)],
    ["Quicksilver 2026-03.csv", capitalOneCsv(marchRows)],
  ]);
  assert.equal(result.transactions.length, yearRows.length);
  assert.equal(result.stats.duplicates_removed, marchRows.length);
  const marchReport = result.reports.find((row) => row.name === "Quicksilver 2026-03.csv");
  assert.equal(marchReport.redundant, true);
  assert.equal(marchReport.duplicate_of, "Quicksilver 2026.csv");
});

test("files with different card numbers are never merged", () => {
  const july = capitalOneCsv([
    { date: "2026-03-31", description: "APPLE.COM/BILL", amount: "20.17", last4: "4412" },
    { date: "2026-03-31", description: "USPS PO 3401450106", amount: "16.24", last4: "4412" },
    { date: "2026-03-28", description: "DRAGON SUSHI", amount: "40.94", last4: "4412" },
  ]);
  const journey = capitalOneCsv([
    { date: "2026-03-31", description: "APPLE.COM/BILL", amount: "20.17", last4: "8890" },
    { date: "2026-03-31", description: "USPS PO 3401450106", amount: "16.24", last4: "8890" },
    { date: "2026-03-28", description: "DRAGON SUSHI", amount: "40.94", last4: "8890" },
  ]);
  const result = importStatementFiles([
    ["Quicksilver.csv", july],
    ["Journey.csv", journey],
  ]);
  assert.equal(result.transactions.length, 6);
  assert.equal(result.stats.duplicates_removed, 0);
  const cards = [...new Set(result.transactions.map((row) => row.card))].sort();
  assert.deepEqual(cards, ["Journey", "Quicksilver"]);
});

test("card numbers let a generic file join the account it belongs to", () => {
  const quicksilver = quicksilverNamed();
  const extra = capitalOneCsv([
    { date: "2026-04-02", description: "TRADER JOE'S #512", amount: "22.30" },
  ]);
  const result = importStatementFiles([
    quicksilver,
    ["2026-04-02_transaction_download.csv", extra],
  ]);
  const cards = new Set(result.transactions.map((row) => row.card));
  assert.deepEqual([...cards], ["Quicksilver"]);
  assert.equal(result.transactions.length, QUICKSILVER_MARCH.length + 1);
});

test("an identical charge on two different cards is two charges", () => {
  // Both cards were used at the same shop on the same day for the same amount.
  // Nothing about the two rows differs except the card, and they must not
  // cancel each other out.
  const quicksilver = capitalOneCsv([
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00", last4: "4412" },
  ]);
  const journey = capitalOneCsv([
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00", last4: "8890" },
  ]);
  const result = importStatementFiles([
    ["Quicksilver.csv", quicksilver],
    ["Journey.csv", journey],
  ]);
  assert.equal(result.transactions.length, 2);
  assert.equal(result.stats.duplicates_removed, 0);
  assert.deepEqual(
    result.transactions.map((row) => row.card_last4).sort(),
    ["4412", "8890"],
  );
});

test("an identical charge on two cards stays two without card numbers", () => {
  // The same case with no card column at all, where only the card name tells
  // the two accounts apart.
  const header = "Date,Description,Amount,Category";
  const line = "03/04/2026,COFFEE SHOP,5.00,Dining";
  const result = importStatementFiles([
    ["Amex.csv", [header, line, ""].join("\n")],
    ["Journey.csv", [header, line, ""].join("\n")],
  ]);
  assert.equal(result.transactions.length, 2);
  assert.deepEqual(
    [...new Set(result.transactions.map((row) => row.card))].sort(),
    ["Amex", "Journey"],
  );
});

test("one statement saved twice still dedupes when neither file has a card column", () => {
  // PR #9's intent: the same export under two names counts once. Here neither
  // file carries a card number, so whole-file overlap has to decide.
  const header = "Date,Description,Amount,Category";
  const body = QUICKSILVER_MARCH.map(
    (row) => `${row.date},${row.description},${row.amount},${row.category}`,
  );
  const result = importStatementFiles([
    ["statement.csv", [header, ...body, ""].join("\n")],
    ["statement (1).csv", [header, ...body, ""].join("\n")],
  ]);
  assert.equal(result.transactions.length, QUICKSILVER_MARCH.length);
  assert.equal(result.stats.duplicates_removed, QUICKSILVER_MARCH.length);
});

test("a generic and a card-named export of one card still dedupe without numbers", () => {
  // The case PR #9 was written for: "Capital One" says nothing about which
  // card, so it must still merge with the Quicksilver export.
  const rows = QUICKSILVER_MARCH.map((row) => ({ ...row, last4: "" }));
  const generic = rows.map((row) => ({ ...row, card: "Capital One" }));
  const named = rows.map((row) => ({ ...row, card: "Quicksilver" }));
  const result = dedupeStatementFiles([
    { name: "download.csv", rows: generic, label: "Capital One" },
    { name: "Quicksilver.csv", rows: named, label: "Quicksilver" },
  ]);
  assert.equal(result.transactions.length, rows.length);
  assert.deepEqual([...new Set(result.transactions.map((row) => row.card))], ["Quicksilver"]);
});

test("one charge shared by two different cards is not enough to merge them", () => {
  // A coincidental match must not make two accounts one, however identical.
  const left = capitalOneCsv([
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00", last4: "4412" },
    { date: "2026-03-05", description: "GROCERY MART", amount: "31.10", last4: "4412" },
  ]);
  const right = capitalOneCsv([
    { date: "2026-03-04", description: "COFFEE SHOP", amount: "5.00", last4: "8890" },
    { date: "2026-03-09", description: "BOOK SHOP", amount: "18.40", last4: "8890" },
  ]);
  const result = importStatementFiles([
    ["Quicksilver.csv", left],
    ["Journey.csv", right],
  ]);
  assert.equal(result.transactions.length, 4);
  assert.equal(result.stats.duplicates_removed, 0);
});

test("identical bytes are not stored twice under a second name", () => {
  const text = capitalOneCsv(QUICKSILVER_MARCH);
  const saved = [{ name: "Quicksilver.csv", data: bytes(text) }];
  const next = applyIncomingUploads({
    previousFiles: saved,
    previousMaps: {},
    incoming: [{ name: "2026-03-31_transaction_download.csv", data: bytes(text) }],
    sampleMode: false,
  });
  assert.equal(next.files.length, 1);
  assert.equal(next.files[0].name, "Quicksilver.csv");
  assert.deepEqual(next.skipped, [
    { name: "2026-03-31_transaction_download.csv", existing: "Quicksilver.csv" },
  ]);
});

test("two identical files picked in one go are stored once", () => {
  const text = capitalOneCsv(QUICKSILVER_MARCH);
  const next = applyIncomingUploads({
    previousFiles: [],
    previousMaps: {},
    incoming: [
      { name: "Quicksilver.csv", data: bytes(text) },
      { name: "2026-03-31_transaction_download.csv", data: bytes(text) },
    ],
    sampleMode: false,
  });
  assert.deepEqual(next.files.map((file) => file.name), ["Quicksilver.csv"]);
  assert.deepEqual(next.skipped, [
    { name: "2026-03-31_transaction_download.csv", existing: "Quicksilver.csv" },
  ]);
});

test("a saved duplicate name is dropped on load, keeping the named card", () => {
  const text = capitalOneCsv(QUICKSILVER_MARCH);
  const next = dropDuplicateContentFiles({
    files: [
      { name: "2026-03-31_transaction_download.csv", data: bytes(text) },
      { name: "Quicksilver.csv", data: bytes(text) },
    ],
    maps: {},
    score: (name) => (name.toLowerCase().includes("quicksilver") ? 100 : 10),
  });
  assert.deepEqual(next.files.map((file) => file.name), ["Quicksilver.csv"]);
  assert.deepEqual(next.removed, ["2026-03-31_transaction_download.csv"]);
});

test("rows that match across two files with no card number are one account", () => {
  const rows = QUICKSILVER_MARCH.map((row) => ({ ...row, last4: "" }));
  const left = rows.map((row) => ({ ...row, card: "Capital One" }));
  const right = rows.map((row) => ({ ...row, card: "Quicksilver" }));
  const groups = groupStatementFiles([
    { name: "a.csv", rows: left, label: "Capital One" },
    { name: "b.csv", rows: right, label: "Quicksilver" },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(rowsOverlapCount(left, right), rows.length);

  const result = dedupeStatementFiles([
    { name: "a.csv", rows: left, label: "Capital One" },
    { name: "b.csv", rows: right, label: "Quicksilver" },
  ]);
  assert.equal(result.transactions.length, rows.length);
  assert.deepEqual([...new Set(result.transactions.map((row) => row.card))], ["Quicksilver"]);
});

test("one coincidental charge does not merge two different cards", () => {
  const left = [
    { card: "Discover", card_last4: "", transaction_date: "2026-03-04", description: "SPOTIFY USA", amount: "13.54" },
    { card: "Discover", card_last4: "", transaction_date: "2026-03-05", description: "AMAZON MKTPL", amount: "29.99" },
  ];
  const right = [
    { card: "Amex", card_last4: "", transaction_date: "2026-03-04", description: "SPOTIFY USA", amount: "13.54" },
    { card: "Amex", card_last4: "", transaction_date: "2026-03-09", description: "SMITHS FOOD", amount: "74.10" },
  ];
  const result = dedupeStatementFiles([
    { name: "Discover.csv", rows: left, label: "Discover" },
    { name: "Amex.csv", rows: right, label: "Amex" },
  ]);
  assert.equal(result.transactions.length, 4);
  assert.equal(result.files.every((file) => file.skipped === 0), true);
});

test("an explicit account name outranks the filename guess", () => {
  const rows = QUICKSILVER_MARCH.map((row) => ({ ...row, card: "Brian Visa", card_last4: "4412" }));
  const other = QUICKSILVER_MARCH.map((row) => ({ ...row, card: "Quicksilver", card_last4: "4412" }));
  const result = dedupeStatementFiles([
    { name: "Quicksilver.csv", rows: other, label: "Quicksilver" },
    { name: "mine.csv", rows, label: "Brian Visa", explicit: true },
  ]);
  assert.equal(result.transactions.length, rows.length);
  assert.deepEqual([...new Set(result.transactions.map((row) => row.card))], ["Brian Visa"]);
});

test("match keys ignore whitespace and case in the description", () => {
  assert.equal(
    transactionMatchKey({ transaction_date: "2026-03-31", amount: "20.17", description: "  apple.com/bill " }),
    transactionMatchKey({ transaction_date: "2026-03-31", amount: 20.17, description: "APPLE.COM/BILL" }),
  );
  assert.equal(dominantLabel([{ card: "Quicksilver" }, { card: "Quicksilver" }, { card: "Capital One" }]), "Quicksilver");
});

test("rows signature is stable regardless of row order", () => {
  const rows = QUICKSILVER_MARCH.map((row) => ({
    transaction_date: row.date,
    amount: row.amount,
    description: row.description,
    card_last4: "4412",
  }));
  assert.equal(rowsSignature(rows), rowsSignature([...rows].reverse()));
});
