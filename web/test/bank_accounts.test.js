/** Bank (checking / savings) statements: detection, signs, masking, dedupe.
 *
 * Step 1 of bank accounts: the statement is imported, named, listed and covered
 * like a card's, but its spending is not in any total yet. These tests pin each
 * of those, and the two rules the module exists for: an account number never
 * travels further than its last four digits, and every row carries an explicit
 * direction rather than a sign someone has to interpret.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  BANK,
  CARD,
  IN,
  OUT,
  bankAccountName,
  detectAccountKind,
  directionForAmount,
  directionFromType,
  isBankRow,
  maskAccountNumber,
  maskCsvAccountNumbers,
  spendingRows,
} from "../js/bank_accounts.js";
import { decodeCsvBytes } from "../js/csv.js";
import { assignTransactionIds, cardIdentity, dedupeStatementFiles } from "../js/dedupe.js";
import { buildFlowModel, flowForRow } from "../js/flow.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { matchingSpendRows } from "../js/chart_filters.js";
import { cardSpendTransactions } from "../js/drilldown.js";
import { buildCoverageModel } from "../js/coverage.js";
import { loadMonthlyByCard } from "../js/plot_spending.js";
import { loadTransactions } from "../js/plot_categories.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";
import { buildCoverageModel as coverageModel } from "../js/coverage.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

/* ---------- the owner's real export, tab- and comma-separated ---------- */

const OWNER_HEADER =
  "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance";

const OWNER_ROWS = [
  ["62913756", "ACME CORP DIRECT DEP", "2026-01-01", "Credit", "2875.44", "6287.99"],
  ["62913756", "VENMO PAYMENT TO R ELLISON", "2026-01-02", "Debit", "1850.00", "4437.99"],
  ["62913756", "KROGER #118", "2026-01-05", "Debit", "90.45", "4347.54"],
  ["62913756", "CAPITAL ONE CARD PAYMENT", "2026-01-08", "Debit", "616.55", "3730.99"],
  ["62913756", "INTEREST PAYMENT", "2026-01-28", "Credit", "1.85", "3732.84"],
];

function ownerCsv(rows = OWNER_ROWS, delimiter = ",") {
  return [OWNER_HEADER.split(",").join(delimiter), ...rows.map((row) => row.join(delimiter)), ""].join("\n");
}

function importOne(name, text) {
  return importStatementFiles([[name, text]]);
}

function bankSample() {
  return importStatementFiles([
    ["2026 Checking.csv", readFileSync(new URL("../sample/2026 Checking.csv", import.meta.url), "utf8")],
  ]);
}

function sampleCardFiles() {
  return ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"].map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
}

/* ---------- detection ---------- */

test("the owner's checking export is detected as a bank account", () => {
  const { kind, reason } = detectAccountKind({
    headers: OWNER_HEADER.split(","),
    rows: Object.fromEntries(OWNER_ROWS.map((row, index) => [index, row])),
  });
  assert.equal(kind, BANK);
  assert.equal(reason, "balance column");
});

test("the owner's export imports as a bank account with a running balance", () => {
  const result = importOne("Checking.csv", ownerCsv());
  const report = result.reports[0];
  assert.equal(report.status, "recognized");
  assert.equal(report.account_kind, BANK);
  assert.equal(report.account_last4, "3756");
  assert.deepEqual(report.accounts, ["Checking ••3756"]);
  assert.equal(result.transactions.length, OWNER_ROWS.length);
  for (const row of result.transactions) {
    assert.equal(row.account_kind, BANK);
    assert.ok(["out", "in"].includes(row.direction));
    assert.match(row.balance, /^-?\d+\.\d{2}$/, "every bank row keeps its running balance");
  }
});

test("a tab-separated export reads the same as a comma-separated one", () => {
  const commas = importOne("Checking.csv", ownerCsv()).transactions;
  const tabs = importOne("Checking.csv", ownerCsv(OWNER_ROWS, "\t")).transactions;
  assert.deepEqual(tabs, commas);
});

test("a tab-separated export with space-padded columns is read cleanly", () => {
  // A real 360 export aligns its columns with runs of spaces. Those are
  // padding, not part of a value, so the description must not keep them.
  const padded = [
    "Account Number\tTransaction Description\tTransaction Date\tTransaction Type\tTransaction Amount\tBalance",
    "62913756\tKROGER #118                 \t2026-01-05\tDebit\t90.45\t4347.54",
    "",
  ].join("\n");
  const result = importOne("Checking.csv", padded);
  assert.equal(result.transactions[0].description, "KROGER #118");
  assert.equal(result.transactions[0].amount, "90.45");
});

test("other common bank layouts are detected too", () => {
  // A running balance is the strongest signal, so it is the reason given even
  // when the file also has a deposit/withdrawal pair.
  const cases = [
    [["Date", "Description", "Deposit", "Withdrawal", "Balance"], "balance column"],
    [["Transaction Date", "Description", "Debit", "Credit", "Balance"], "balance column"],
    [["Date", "Description", "Amount", "Balance"], "balance column"],
    // Without a balance, the withdrawal/deposit pair still makes it a bank.
    [["Date", "Description", "Deposit", "Withdrawal"], "deposit and withdrawal columns"],
    [["Date", "Description", "Money Out", "Money In"], "deposit and withdrawal columns"],
  ];
  for (const [headers, reason] of cases) {
    const detected = detectAccountKind({ headers });
    assert.equal(detected.kind, BANK, headers.join(", "));
    assert.equal(detected.reason, reason);
  }
});

test("a card statement stays a card, even with an account number and a type", () => {
  const cases = [
    ["Transaction Date", "Posted Date", "Card No.", "Description", "Category", "Debit", "Credit"],
    ["Trans. Date", "Post Date", "Description", "Amount", "Category"],
    ["Date", "Description", "Amount", "Category"],
    ["Date", "Description", "Card Member", "Account #", "Amount", "Appears On Your Statement As"],
  ];
  for (const headers of cases) {
    assert.equal(detectAccountKind({ headers }).kind, CARD, headers.join(", "));
  }
});

test("a Type column only makes a bank when its values say so", () => {
  const headers = ["Transaction Date", "Post Date", "Description", "Category", "Type", "Amount", "Memo"];
  // Chase writes "Sale"/"Return", which names no direction, so it stays a card.
  const chaseRows = [
    { Type: "Sale" },
    { Type: "Sale" },
    { Type: "Return" },
  ];
  assert.equal(detectAccountKind({ headers, rows: chaseRows }).kind, CARD);

  const bankRows = [{ Type: "Debit" }, { Type: "Credit" }, { Type: "Debit" }];
  assert.equal(detectAccountKind({ headers, rows: bankRows }).kind, BANK);
});

test("a statement total is not a running balance", () => {
  assert.equal(
    detectAccountKind({ headers: ["Date", "Description", "Amount", "Balance Due"] }).kind,
    CARD,
  );
  assert.equal(
    detectAccountKind({ headers: ["Date", "Description", "Amount", "New Balance"] }).kind,
    CARD,
  );
});

/* ---------- sign normalization ---------- */

test("Debit and Credit types become out and in, whatever the amount's sign", () => {
  const text = [
    "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance",
    "62913756,GROCERY,2026-01-05,Debit,90.45,4347.54",
    "62913756,PAYROLL,2026-01-06,Credit,2875.44,7222.98",
    "62913756,REFUND,2026-01-07,Debit,-12.00,7210.98",
    "62913756,PAYMENT,2026-01-08,Credit,-100.00,7110.98",
    "",
  ].join("\n");
  const rows = importOne("Checking.csv", text).transactions;
  const byDescription = Object.fromEntries(rows.map((row) => [row.description, row]));

  assert.equal(byDescription.GROCERY.direction, OUT);
  assert.equal(byDescription.GROCERY.amount, "90.45", "money out is stored positive");
  assert.equal(byDescription.PAYROLL.direction, IN);
  assert.equal(byDescription.PAYROLL.amount, "-2875.44", "money in is stored negative");
  // A negative amount under a Debit type is still money out: the type wins.
  assert.equal(byDescription.REFUND.direction, OUT);
  assert.equal(byDescription.REFUND.amount, "12.00");
  assert.equal(byDescription.PAYMENT.direction, IN);
  assert.equal(byDescription.PAYMENT.amount, "-100.00");
});

test("a signed amount with no type column reads positive-out, negative-in", () => {
  const text = [
    "Date,Description,Amount,Balance",
    "2026-01-05,GROCERY,90.45,4347.54",
    "2026-01-06,PAYROLL,-2875.44,7222.98",
    "",
  ].join("\n");
  const rows = importOne("Checking.csv", text).transactions;
  assert.deepEqual(
    rows.map((row) => [row.description, row.direction, row.amount]),
    [
      ["GROCERY", OUT, "90.45"],
      ["PAYROLL", IN, "-2875.44"],
    ],
  );
});

test("deposit and withdrawal columns carry the direction themselves", () => {
  const text = [
    "Date,Description,Deposit,Withdrawal,Balance",
    "2026-01-05,GROCERY,,90.45,4347.54",
    "2026-01-06,PAYROLL,2875.44,,7222.98",
    "",
  ].join("\n");
  const rows = importOne("Checking.csv", text).transactions;
  const byDescription = Object.fromEntries(rows.map((row) => [row.description, row]));
  assert.equal(byDescription.GROCERY.direction, OUT);
  assert.equal(byDescription.GROCERY.amount, "90.45");
  assert.equal(byDescription.PAYROLL.direction, IN);
  assert.equal(byDescription.PAYROLL.amount, "-2875.44");
});

test("debit and credit columns carry the direction too", () => {
  const text = [
    "Transaction Date,Description,Debit,Credit,Balance",
    "2026-01-05,GROCERY,90.45,,4347.54",
    "2026-01-06,PAYROLL,,2875.44,7222.98",
    "",
  ].join("\n");
  const rows = importOne("Checking.csv", text).transactions;
  assert.deepEqual(
    rows.map((row) => [row.description, row.direction, row.amount]),
    [
      ["GROCERY", OUT, "90.45"],
      ["PAYROLL", IN, "-2875.44"],
    ],
  );
});

test("a bank statement keeps its deposits; spend-only would drop half of it", () => {
  const result = importOne("Checking.csv", ownerCsv());
  const inRows = result.transactions.filter((row) => row.direction === IN);
  assert.equal(inRows.length, 2, "the two credits survive the import");
  assert.equal(result.reports[0].mapping.spend_only, false);
});

test("direction helpers agree with each other", () => {
  assert.equal(directionFromType("Debit"), OUT);
  assert.equal(directionFromType("Withdrawal"), OUT);
  assert.equal(directionFromType("Credit"), IN);
  assert.equal(directionFromType("Deposit"), IN);
  assert.equal(directionFromType("Credit Card Payment"), OUT, "a card payment leaves the account");
  assert.equal(directionFromType("Transfer to savings"), OUT);
  assert.equal(directionFromType("Transfer from savings"), IN);
  assert.equal(directionFromType("Sale"), "", "a word that names no direction says nothing");
  assert.equal(directionForAmount(20), OUT);
  assert.equal(directionForAmount(-20), IN);
  assert.equal(directionForAmount(0), "");
});

/* ---------- masking ---------- */

test("an account number is masked to its last four digits", () => {
  assert.equal(maskAccountNumber("62913756"), "3756");
  assert.equal(maskAccountNumber("6291-3756"), "3756");
  assert.equal(maskAccountNumber("  **** 3756 "), "3756");
  assert.equal(maskAccountNumber("3756"), "3756");
  assert.equal(maskAccountNumber(""), "");
  assert.equal(maskAccountNumber(null), "");
});

test("masking rewrites only the account number and leaves the file intact", () => {
  const text = ownerCsv();
  const masked = maskCsvAccountNumbers(text);
  assert.ok(!masked.includes("62913756"), "the full number is gone");
  const maskedLines = masked.split("\n");
  const originalLines = text.split("\n");
  assert.equal(maskedLines[0], originalLines[0], "the header is untouched");
  assert.equal(maskedLines[1], "3756,ACME CORP DIRECT DEP,2026-01-01,Credit,2875.44,6287.99");
  // Every other line differs only in its account-number cell.
  for (let i = 2; i < originalLines.length; i += 1) {
    assert.equal(maskedLines[i], originalLines[i].replace(/^62913756/, "3756"));
  }
});

test("masking is idempotent and keeps quoting and line endings", () => {
  const text = [
    '"Account Number","Transaction Description","Transaction Date","Transaction Type","Transaction Amount","Balance"',
    '"62913756","ACME, CORP","2026-01-01","Credit","2875.44","6287.99"',
    "",
  ].join("\r\n");
  const once = maskCsvAccountNumbers(text);
  assert.ok(once.includes('"3756"'), "the quoted cell stays quoted");
  assert.ok(once.includes('"ACME, CORP"'), "a quoted comma is untouched");
  assert.ok(once.includes("\r\n"), "line endings survive");
  assert.equal(maskCsvAccountNumbers(once), once, "masking twice changes nothing");
});

test("an account number above the header is masked too", () => {
  const text = ["Account Number: 62913756", OWNER_HEADER, OWNER_ROWS[0].join(","), ""].join("\n");
  const masked = maskCsvAccountNumbers(text);
  assert.ok(!masked.includes("62913756"));
  assert.match(masked, /^Account Number: 3756/);
});

test("nothing persisted holds more than four digits of the account number", () => {
  const result = importOne("Checking.csv", ownerCsv());
  const everything = JSON.stringify(result);
  assert.ok(!everything.includes("62913756"), "the full number appears nowhere in the import");
  for (const row of result.transactions) {
    assert.equal(row.card_last4, "3756");
    assert.ok(!JSON.stringify(row).includes("62913756"));
  }
});

/* ---------- naming ---------- */

test("a bank account is named like a card, with its last four digits", () => {
  assert.equal(bankAccountName("Checking", "3756"), "Checking ••3756");
  assert.equal(bankAccountName("Checking", ""), "Checking");
  assert.equal(bankAccountName("", "3756"), "Bank account ••3756");
  assert.equal(bankAccountName("62913756", "3756"), "Bank account ••3756");
  assert.equal(bankAccountName("Checking ••3756", "3756"), "Checking ••3756", "not suffixed twice");
});

test("the bundled bank sample is named from its file and its digits", () => {
  const result = bankSample();
  const report = result.reports[0];
  assert.equal(report.account_kind, BANK);
  assert.equal(report.account_last4, "3756");
  assert.deepEqual(report.accounts, ["Checking ••3756"]);
  assert.ok(result.transactions.every((row) => row.card === "Checking ••3756"));
});

test("the sample bank statement has the shapes the later steps need", () => {
  const rows = bankSample().transactions;
  const descriptions = rows.map((row) => row.description);
  // Card payments to the three issuers.
  for (const issuer of ["CAPITAL ONE CARD PAYMENT", "DISCOVER PAYMENT", "AMEX EPAYMENT"]) {
    assert.ok(descriptions.includes(issuer), `no ${issuer} in the sample`);
  }
  // Payroll, rent through Cash App, a roommate's half back, a Venmo send and a
  // transfer to savings.
  assert.ok(descriptions.includes("ACME CORP DIRECT DEP"));
  assert.ok(descriptions.includes("CASH APP*PARK AVENUE APTS RENT"));
  assert.ok(descriptions.includes("VENMO PAYMENT FROM J KIM"));
  assert.ok(descriptions.some((text) => text.startsWith("VENMO")));
  assert.ok(descriptions.includes("TRANSFER TO SAVINGS"));
  // The balance is a running one, in the file's own order: each balance moves by
  // that row's amount, down for money out and up for money in. The parsed rows
  // are re-sorted for the charts, so this walks the file itself.
  const text = readFileSync(new URL("../sample/2026 Checking.csv", import.meta.url), "utf8");
  const lines = text.trim().split(/\r?\n/).slice(1);
  let running = null;
  for (const line of lines) {
    const cells = line.split(",");
    const [description, , type, amountText, balanceText] = cells.slice(1);
    const amount = Number(amountText);
    const balance = Number(balanceText);
    const signed = type === "Debit" ? -amount : amount;
    if (running != null) {
      assert.ok(
        Math.abs(running + signed - balance) < 0.005,
        `${description}: balance ${balance} is not ${(running + signed).toFixed(2)}`,
      );
    }
    running = balance;
  }
});

/* ---------- dedupe ---------- */

test("a bank row dedupes on date, amount, description and last four", () => {
  const text = ownerCsv();
  const result = importStatementFiles([
    ["Checking.csv", text],
    ["Checking (1).csv", text],
  ]);
  assert.equal(result.transactions.length, OWNER_ROWS.length);
  assert.equal(result.stats.duplicates_removed, OWNER_ROWS.length);
  const byName = Object.fromEntries(result.reports.map((report) => [report.name, report]));
  assert.equal(byName["Checking (1).csv"].duplicate_rows, OWNER_ROWS.length);
  assert.equal(byName["Checking (1).csv"].duplicate_of, "Checking.csv");
  assert.equal(byName["Checking (1).csv"].redundant, true);
});

test("two bank accounts with different digits stay two accounts", () => {
  const other = OWNER_ROWS.map((row) => ["99110022", ...row.slice(1)]);
  const result = importStatementFiles([
    ["Checking.csv", ownerCsv()],
    ["Checking 2.csv", ownerCsv(other)],
  ]);
  assert.equal(result.transactions.length, OWNER_ROWS.length * 2);
  assert.equal(result.stats.duplicates_removed, 0);
  // Both files are called "Checking", so the digits are what keeps them apart.
  assert.deepEqual(
    [...new Set(result.transactions.map((row) => row.card))].sort(),
    ["Checking ••0022", "Checking ••3756"],
  );
});
test("a bank account and a card sharing a last four are never one account", () => {
  // A checking account ending 4412 and the Journey card ending 4412: the digits
  // match, the accounts do not.
  const cardCsv = [
    "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit",
    "2026-01-05,2026-01-06,4412,KROGER #118,Merchandise,90.45,",
    "",
  ].join("\n");
  const bankCsv = [
    "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance",
    "62914412,KROGER #118,2026-01-05,Debit,90.45,4347.54",
    "",
  ].join("\n");
  const result = importStatementFiles([
    ["Journey.csv", cardCsv],
    ["Checking.csv", bankCsv],
  ]);
  assert.equal(result.transactions.length, 2, "the same charge on a card and from a bank is two rows");
  assert.equal(result.stats.duplicates_removed, 0);
  assert.equal(cardIdentity("Checking ••4412", "4412", "bank"), "bank:#4412");
  assert.equal(cardIdentity("Journey", "4412", ""), "#4412");
});

test("a bank row's identity is stable across a re-upload", () => {
  const first = assignTransactionIds(importOne("Checking.csv", ownerCsv()).transactions);
  const second = assignTransactionIds(importOne("Checking.csv", ownerCsv()).transactions);
  assert.deepEqual(
    first.map((row) => row.tx_id),
    second.map((row) => row.tx_id),
  );
});

test("a repeated charge inside one bank file is kept", () => {
  const rows = [
    ["62913756", "COFFEE SHOP", "2026-01-05", "Debit", "5.00", "4342.54"],
    ["62913756", "COFFEE SHOP", "2026-01-05", "Debit", "5.00", "4337.54"],
  ];
  const result = importOne("Checking.csv", ownerCsv(rows));
  assert.equal(result.transactions.length, 2);
});

test("dedupe keeps the running balance from whichever copy carried it", () => {
  const withBalance = ownerCsv([OWNER_ROWS[0]]);
  const noBalance = [
    "Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount",
    "62913756,ACME CORP DIRECT DEP,2026-01-01,Credit,2875.44",
    "",
  ].join("\n");
  const merged = dedupeStatementFiles([
    { name: "a.csv", rows: importOne("a.csv", noBalance).transactions, label: "Checking ••3756" },
    { name: "b.csv", rows: importOne("b.csv", withBalance).transactions, label: "Checking ••3756" },
  ]);
  assert.equal(merged.transactions.length, 1);
  assert.equal(merged.transactions[0].balance, "6287.99");
});

/* ---------- exclusion from spending ---------- */

test("a bank account's spending rows now count, and its income does not", () => {
  const rows = bankSample().transactions;
  const flows = buildFlowModel({ rows });
  const loaded = loadTransactions({ rows, useMerchantRules: false, flows });
  // Rent, utilities, the Venmo send, the card payments' other halves: the
  // outflows that are not transfers.
  assert.ok(loaded.length > 0, "a checking account's spending is in the totals now");
  assert.ok(
    loaded.every((row) => Number(row.amount) > 0),
    "only money out counts; payroll and interest are income",
  );
  const descriptions = new Set(loaded.map((row) => row.description));
  assert.ok(descriptions.has("CASH APP*PARK AVENUE APTS RENT"));
  assert.ok(descriptions.has("CITY WATER UTILITY"));
  assert.ok(!descriptions.has("ACME CORP DIRECT DEP"), "payroll is not spending");
  assert.ok(!descriptions.has("INTEREST PAYMENT"), "interest is not spending");
  // The roommate's half is money in, and until the visitor files it as a
  // repayment it is income: it is not spending on its own.
  assert.ok(!descriptions.has("VENMO PAYMENT FROM J KIM"), "a credit is not spending");
  assert.ok(!descriptions.has("TRANSFER TO SAVINGS"), "a move to savings is a transfer");
  // With only the account uploaded, the payments have no card statement to
  // match, so they count as one lump each rather than vanishing. That is the
  // behaviour step 2 asks for: the money did leave, so it was spent.
  assert.ok(descriptions.has("CAPITAL ONE CARD PAYMENT"));
  const lump = loaded.find((row) => row.description === "CAPITAL ONE CARD PAYMENT");
  assert.equal(lump.category, "Card payment (no statement)");
  assert.match(lump.flowHint, /Capital One statements/);
});

test("the same payments become transfers once the card statements are uploaded", () => {
  const files = [
    ["2026 Checking.csv", readFileSync(new URL("../sample/2026 Checking.csv", import.meta.url), "utf8")],
    ["2026 Journey.csv", readFileSync(new URL("../sample/2026 Journey.csv", import.meta.url), "utf8")],
  ];
  const rows = assignTransactionIds(importStatementFiles(files).transactions);
  const flows = buildFlowModel({ rows });
  const loaded = loadTransactions({ rows, useMerchantRules: false, flows });
  // Discover and Amex are still not uploaded, so their payments are lumps.
  const lumps = loaded.filter((row) => row.category === "Card payment (no statement)");
  assert.ok(lumps.length > 0);
  assert.ok(
    lumps.every((row) => /DISCOVER|AMEX/.test(row.description)),
    "the Journey payments are explained by its statement, so none of them is a lump",
  );
  const journeyPairs = flows.pairs.filter((pair) => pair.kind === "card");
  assert.equal(journeyPairs.length, 12, "every Journey payment matched its card credit");
});

test("adding the bank file leaves the card spending exactly as it was", () => {
  // The card rows are what they were: the payments that were already transfers
  // stay transfers, and no purchase changes category or amount. What the bank
  // file adds is its own spending (rent, utilities, the Venmo send), which is
  // step 2's whole point.
  const cardsOnly = importStatementFiles(sampleCardFiles()).transactions;
  const withBank = importStatementFiles([
    ...sampleCardFiles(),
    ["2026 Checking.csv", readFileSync(new URL("../sample/2026 Checking.csv", import.meta.url), "utf8")],
  ]).transactions;
  assert.ok(withBank.some((row) => isBankRow(row)), "the bank rows really are there");

  const cardSpending = (rows) => {
    const flows = buildFlowModel({ rows });
    return rows
      .filter((row) => !isBankRow(row))
      .filter((row) => flowForRow(flows, row)?.kind === "spending")
      .map((row) => [row.transaction_date, row.description, row.amount])
      .sort();
  };
  assert.deepEqual(cardSpending(withBank), cardSpending(cardsOnly));

  // The card chart's card series are unchanged; the account gets a series of its
  // own, which is step 2's point.
  const [monthsBefore, cardsBefore, dataBefore] = loadMonthlyByCard({ rows: cardsOnly });
  const [monthsAfter, cardsAfter, dataAfter] = loadMonthlyByCard({ rows: withBank });
  assert.deepEqual(monthsAfter, monthsBefore);
  assert.deepEqual(
    cardsAfter.filter((card) => cardsBefore.includes(card)),
    cardsBefore,
    "every card the chart had before is still there, in the same order",
  );
  for (const month of monthsBefore) {
    for (const card of cardsBefore) {
      assert.equal(dataAfter[month][card], dataBefore[month][card], `${card} in ${month}`);
    }
  }
});

test("the card payments are counted once, not twice", () => {
  // The failure this guards against: the account shows the money leaving and
  // the card shows it arriving, so a naive sum counts the same payment twice.
  const withBank = importStatementFiles([
    ...sampleCardFiles(),
    ["2026 Checking.csv", readFileSync(new URL("../sample/2026 Checking.csv", import.meta.url), "utf8")],
  ]).transactions;
  const flows = buildFlowModel({ rows: assignTransactionIds(withBank) });
  const pairs = flows.pairs.filter((pair) => pair.kind === "card");
  assert.equal(pairs.length, 36, "one pair per card per month");
  for (const pair of pairs) {
    assert.equal(
      Math.abs(Number(pair.bank.amount)),
      Math.abs(Number(pair.card.amount)),
      "the two sides are the same money",
    );
  }
  // Every one of those 72 rows is a transfer, so none of them is spending.
  const numbered = assignTransactionIds(withBank);
  const paymentRows = numbered.filter(
    (row) => /CARD PAYMENT|DISCOVER PAYMENT|AMEX EPAYMENT|AUTOPAY PAYMENT|INTERNET PAYMENT|PAYMENT RECEIVED/.test(row.description),
  );
  assert.equal(paymentRows.length, 72);
  for (const row of paymentRows) {
    assert.equal(flowForRow(flows, row).kind, "transfer", row.description);
  }
});

test("spendingRows still drops every bank row, for callers that want cards only", () => {
  const rows = [
    { card: "Amex", amount: "10.00" },
    { card: "Checking ••3756", amount: "10.00", account_kind: "bank" },
  ];
  assert.deepEqual(spendingRows(rows), [{ card: "Amex", amount: "10.00" }]);
});

/* ---------- listing and coverage ---------- */

test("a bank account is its own row on the coverage chart", () => {
  const result = importStatementFiles([
    ...sampleCardFiles(),
    ["2026 Checking.csv", readFileSync(new URL("../sample/2026 Checking.csv", import.meta.url), "utf8")],
  ]);
  const files = result.reports
    .filter((report) => report.status === "recognized")
    .map((report) => ({
      name: report.name,
      card: report.accounts[0],
      kind: report.account_kind,
      dates: report.dates,
      count: report.rows_kept,
    }));
  const model = buildCoverageModel({ files });
  const names = model.cards.map((card) => card.name);
  assert.ok(names.includes("Checking ••3756"), `coverage rows: ${names.join(", ")}`);
  const bankRow = model.cards.find((card) => card.name === "Checking ••3756");
  assert.equal(bankRow.kind, "bank");
  // Coverage counts the days a statement touches, not its rows.
  const bankDates = new Set(bankSample().transactions.map((row) => row.transaction_date));
  assert.equal(bankRow.transactionCount, bankDates.size);
  // The card rows are untouched by the bank file.
  for (const name of ["Amex", "Discover", "Journey"]) {
    const row = model.cards.find((card) => card.name === name);
    assert.equal(row.kind, "card");
  }
});

test("a bank row is never merged into a card row with the same digits", () => {
  const model = coverageModel({
    files: [
      { name: "Journey.csv", card: "Journey", dates: ["2026-01-05", "2026-01-06"], count: 2 },
      {
        name: "Checking.csv",
        card: "Checking ••4412",
        kind: "bank",
        dates: ["2026-01-05", "2026-01-06"],
        count: 2,
      },
    ],
  });
  assert.equal(model.cards.length, 2);
  assert.deepEqual(
    model.cards.map((card) => [card.name, card.kind]),
    [
      ["Journey", "card"],
      ["Checking ••4412", "bank"],
    ],
  );
});

test("the pending note is gone now that bank spending counts", () => {
  // Step 1 showed a note saying bank spending was coming; step 2 delivers it, so
  // the note would now be wrong. The notice that replaced it is the card-payment
  // review, which says what actually happened.
  const source = readFileSync(new URL("../js/bank_accounts.js", import.meta.url), "utf8");
  assert.ok(!/spending from them is coming next/.test(source));
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.ok(!/spending from them is coming next/.test(app));
  assert.match(app, /flowNoticeHtml/, "the card-payment notice is what the page says now");
});

test("the coverage summary calls a bank account a bank account", () => {
  const steady = (card, month, kind) => ({
    name: `${card} ${month}.csv`,
    card,
    kind,
    dates: Array.from({ length: 28 }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`),
    count: 28,
  });
  const mixed = buildCoverageModel({
    files: [steady("Amex", "2026-01"), steady("Checking ••3756", "2026-01", "bank")],
  });
  assert.equal(mixed.summary, "1 card, 1 bank account, no gaps");
  const cardsOnly = buildCoverageModel({ files: [steady("Amex", "2026-01")] });
  assert.equal(cardsOnly.summary, "1 card, no gaps", "a card-only chart reads as before");
  const bankOnly = buildCoverageModel({ files: [steady("Checking", "2026-01", "bank")] });
  assert.equal(bankOnly.summary, "1 bank account, no gaps");
});

test("the bank coverage row survives the card selection that hides it from the filters", () => {
  // Regression: the filter panel only offers accounts with spending in them, so
  // syncing the selection from that shorter list dropped the bank account and
  // its coverage row disappeared from Statements. The selection tracks every
  // account; only the switches are narrowed.
  const files = [
    { name: "Amex.csv", card: "Amex", kind: "card", dates: ["2026-01-05", "2026-02-05"], count: 2 },
    {
      name: "Checking.csv",
      card: "Checking ••3756",
      kind: "bank",
      dates: ["2026-01-06", "2026-02-06"],
      count: 2,
    },
  ];
  // A selection synced from the spending accounts only.
  const spendOnlySelection = ["Amex"];
  const hidden = buildCoverageModel({ files, onlyCards: new Set(spendOnlySelection) });
  assert.deepEqual(hidden.cards.map((card) => card.name), ["Amex"]);

  // A selection that tracks every account keeps the bank row.
  const allSelection = ["Amex", "Checking ••3756"];
  const shown = buildCoverageModel({ files, onlyCards: new Set(allSelection) });
  assert.deepEqual(
    shown.cards.map((card) => [card.name, card.kind]),
    [
      ["Amex", "card"],
      ["Checking ••3756", "bank"],
    ],
  );
  assert.equal(shown.summary, "1 card, 1 bank account, no gaps");
});

test("the app's filter list is the spending accounts, not every account", () => {
  // A static check over the source: the switch list must come from the spending
  // rows, and the selection must still be synced from every account.
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  // The list is every account with a spending row: a card, and now a bank
  // account too. An account whose rows are all transfers is left out.
  const fn = app.slice(app.indexOf("function spendCardsFromRows"), app.indexOf("function selectedCardSet"));
  assert.match(fn, /flowForRow\(state\.flows, row\)/);
  assert.match(fn, /flow\.kind === TRANSFER/);
  assert.ok(!/spendingRows\(/.test(fn), "bank spending counts now, so bank rows are not dropped wholesale");
  const filters = app.slice(app.indexOf("function filtersHtml"), app.indexOf("function categoryTogglesHtml"));
  assert.match(filters, /spendCardsFromRows\(rows\)/, "the switches list the spending accounts");
  assert.match(
    filters,
    /syncSelectedCards\(cardsFromRows\(rows\)\)/,
    "the selection tracks every account, so coverage keeps its bank row",
  );
  const renderApp = app.slice(app.indexOf("function renderApp()"), app.indexOf("/* ---------- overlays"));
  assert.match(renderApp, /syncSelectedCards\(cardsFromRows\(rows\)\)/);
  assert.match(renderApp, /selectedCardSet\(spendCards\)/, "the chart filter is the spending accounts");
});

test("a card filter never hides the bank account's coverage row", () => {
  // Regression: unticking a card dropped the bank row too, so the timeline
  // stopped showing a statement that is still in the folder. Coverage is about
  // which statements are loaded, so the bank rows are added back whatever the
  // card filter says.
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const statements = app.slice(app.indexOf("function renderStatements()"), app.indexOf("function navButtons"));
  assert.match(statements, /bankCards/, "the bank accounts are collected separately");
  assert.match(
    statements,
    /\.\.\.bankCards/,
    "the coverage card set is the selection plus every bank account",
  );
  assert.match(statements, /onlyCards: coveredCards/);

  // And the model itself keeps a bank row when it is in the card set.
  const files = [
    { name: "Discover.csv", card: "Discover", kind: "card", dates: ["2026-01-05"], count: 1 },
    { name: "Checking.csv", card: "Checking ••3756", kind: "bank", dates: ["2026-01-06"], count: 1 },
  ];
  const model = buildCoverageModel({ files, onlyCards: ["Discover", "Checking ••3756"] });
  assert.deepEqual(
    model.cards.map((card) => card.name).sort(),
    ["Checking ••3756", "Discover"],
  );
});

/* ---------- the sample set ---------- */

test("the bundled samples include the bank file and still import as a set", () => {
  const names = ["2026 Amex.csv", "2026 Checking.csv", "2026 Discover.csv", "2026 Journey.csv"];
  const files = names.map((name) => [
    name,
    decodeCsvBytes(readFileSync(new URL(`../sample/${name}`, import.meta.url))),
  ]);
  const result = importStatementFiles(files);
  assert.equal(result.stats.files, 4);
  assert.equal(result.stats.recognized, 4);
  assert.equal(result.stats.errors, 0);
  assert.equal(
    result.reports.filter((report) => report.account_kind === BANK).length,
    1,
    "exactly one sample is a bank account",
  );
});

/* ---------- the bundled samples stay honest ---------- */

test("the card samples are the ones the app has always shipped", () => {
  // Regression: step 2 briefly rewrote each card's payment credit so it would
  // match the checking account, which quietly changed what the sample cards say.
  // The account bends to the cards, never the other way round.
  //
  // Pinned by content, not by a checksum of the whole file, so an unrelated
  // sample change is still visible in a diff rather than failing here.
  const expected = {
    "2026 Journey.csv": { description: "AUTOPAY PAYMENT", amount: "420.00", day: "2026-01-25" },
    "2026 Discover.csv": { description: "INTERNET PAYMENT", amount: "-310.00", day: "01/26/2026" },
    "2026 Amex.csv": { description: "PAYMENT RECEIVED", amount: "-500.00", day: "01/27/2026" },
  };
  for (const [name, want] of Object.entries(expected)) {
    const text = readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8");
    const line = text.split(/\r?\n/).find((row) => row.includes(want.description));
    assert.ok(line, `${name} has no ${want.description}`);
    assert.ok(line.includes(want.amount), `${name}: ${want.description} is not ${want.amount}`);
    assert.ok(line.startsWith(want.day), `${name}: ${want.description} is not on ${want.day}`);
  }
});

test("the checking account pays the exact amounts the card samples show", () => {
  // This is what makes all 36 payments match without touching a card sample.
  const result = importStatementFiles([
    ["2026 Checking.csv", readFileSync(new URL("../sample/2026 Checking.csv", import.meta.url), "utf8")],
  ]);
  const payments = result.transactions.filter((row) => /CARD PAYMENT|DISCOVER PAYMENT|AMEX EPAYMENT/.test(row.description));
  assert.equal(payments.length, 36);
  const amounts = new Set(payments.map((row) => Number(row.amount).toFixed(2)));
  assert.deepEqual([...amounts].sort(), ["310.00", "420.00", "500.00"]);
});
