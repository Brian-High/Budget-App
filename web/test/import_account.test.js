import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  accountNameForFile,
  accountNameFromFilename,
  importStatementFiles,
  inferAccountFromHeaders,
  readStatementDicts,
  suggestColumns,
} from "../js/import_mapping.js";

const AMEX_ACTIVITY = [
  "Date,Description,Amount,Category",
  "01/12/2026,WHOLEFDS ABQ #10791,42.18,Merchandise-Groceries",
  "01/13/2026,SMITHS FOOD #4496 00ALBUQUE,31.07,Merchandise-Groceries",
  "01/14/2026,TRADER JOE S #167,27.55,Merchandise-Groceries",
  "",
].join("\n");

const AMEX_EXPORT = [
  "Date,Description,Card Member,Account #,Amount,Appears On Your Statement As",
  "01/12/2026,WHOLEFDS ABQ #10791,BRIAN,1234,42.18,WHOLEFDS ABQ",
  "01/13/2026,SMITHS FOOD,BRIAN,1234,31.07,SMITHS FOOD",
  "",
].join("\n");

const DISCOVER_EXPORT = [
  "Trans. Date,Post Date,Description,Amount,Category",
  "01/12/2026,01/13/2026,WHOLEFDS ABQ #10791,42.18,Supermarkets",
  "01/13/2026,01/14/2026,SMITHS FOOD,31.07,Supermarkets",
  "",
].join("\n");

const CAPITAL_ONE_EXPORT = [
  "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit",
  "2026-01-12,2026-01-13,4412,WHOLEFDS ABQ #10791,Merchandise,42.18,",
  "2026-01-13,2026-01-14,4412,SMITHS FOOD,Merchandise,31.07,",
  "",
].join("\n");

const CHASE_EXPORT = [
  "Transaction Date,Post Date,Description,Category,Type,Amount,Memo",
  "01/12/2026,01/13/2026,WHOLEFDS ABQ #10791,Groceries,Sale,-42.18,",
  "01/13/2026,01/14/2026,SMITHS FOOD,Groceries,Sale,-31.07,",
  "",
].join("\n");

test("generic filenames no longer stop at Account", () => {
  assert.equal(accountNameFromFilename("Account_activity.csv"), null);
  assert.equal(accountNameFromFilename("Account-2026.csv"), null);
  assert.equal(accountNameFromFilename("2026-08-18_transaction_download.csv"), null);
  assert.equal(accountNameFromFilename("2026 Amex.csv"), "Amex");
});

test("Account_activity.csv infers the issuer from CSV headers", () => {
  const cases = [
    [AMEX_ACTIVITY, "Amex"],
    [AMEX_EXPORT, "Amex"],
    [DISCOVER_EXPORT, "Discover"],
    [CAPITAL_ONE_EXPORT, "Capital One"],
    [CHASE_EXPORT, "Chase"],
  ];
  for (const [text, expected] of cases) {
    const [headers] = readStatementDicts(text);
    assert.equal(inferAccountFromHeaders(headers, text), expected);
    assert.equal(accountNameForFile("Account_activity.csv", headers, text), expected);
    const result = importStatementFiles([["Account_activity.csv", text]]);
    assert.equal(result.reports[0].status, "recognized");
    assert.deepEqual(result.reports[0].accounts, [expected]);
    assert.ok(result.transactions.every((row) => row.card === expected));
    assert.equal(
      result.transactions.some((row) => row.card === "Account"),
      false,
    );
  }
});

test("custom account-name overrides replace the guessed issuer", () => {
  const [headers] = readStatementDicts(AMEX_ACTIVITY);
  const [mode, cols] = suggestColumns(headers);
  const mapping = {
    card: "Brian Amex",
    amount_mode: mode,
    columns: cols,
    spend_only: true,
    invert_amount: false,
  };
  const result = importStatementFiles([["Account_activity.csv", AMEX_ACTIVITY]], {
    "Account_activity.csv": mapping,
  });
  assert.deepEqual(result.reports[0].accounts, ["Brian Amex"]);
  assert.ok(result.transactions.every((row) => row.card === "Brian Amex"));
});

test("sample filenames still win over header guesses", () => {
  const text = readFileSync(new URL("../sample/2026 Journey.csv", import.meta.url), "utf8");
  const result = importStatementFiles([["2026 Journey.csv", text]]);
  assert.deepEqual(result.reports[0].accounts, ["Journey"]);
});
