/** The visitor's own decisions: identity, precedence, persistence shape. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DECISION_VERSION,
  clearCategoryRename,
  countDecisions,
  decisionFor,
  emptyDecisions,
  exportDecisions,
  importDecisions,
  listDecisions,
  merchantKey,
  merchantName,
  normalizeDecisions,
  orphanedTransactions,
  relinkDecision,
  removeDecision,
  renameCategory,
  setCategoryRename,
  setMerchantDecision,
  setTransactionDecision,
} from "../js/decisions.js";
import { assignTransactionIds, transactionId } from "../js/dedupe.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadTransactions } from "../js/plot_categories.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { colorForCategory } from "../js/plot_categories.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

function row(overrides = {}) {
  return {
    transaction_date: "2026-03-04",
    amount: "5.00",
    description: "COFFEE SHOP",
    card: "Quicksilver",
    card_last4: "4412",
    category: "Restaurant",
    ...overrides,
  };
}

function withId(overrides = {}) {
  const [first] = assignTransactionIds([row(overrides)]);
  return first;
}

test("merchant key ignores store numbers, processors and order codes", () => {
  assert.equal(merchantKey("WHOLEFDS MKT 102"), merchantKey("WHOLEFDS MKT #102"));
  assert.equal(merchantKey("AMZN Mktp US*2H4KL9"), merchantKey("AMAZON MARKETPLACE"));
  assert.equal(merchantKey("TST* TWO FOOLS"), merchantKey("TWO FOOLS"));
  assert.equal(merchantKey("SHELL OIL 12991"), merchantKey("SHELL OIL 57443"));
  assert.equal(merchantKey("NETFLIX.COM 866-579-7172"), merchantKey("NETFLIX.COM"));
  // Different merchants must not collide.
  assert.notEqual(merchantKey("SHELL OIL 12991"), merchantKey("CHIPOTLE 2210"));
});

test("merchant name reads as a name, not a bank string", () => {
  assert.equal(merchantName("WHOLEFDS MKT 102"), "Whole Foods");
  assert.equal(merchantName("AMZN Mktp US*2H4KL9"), "Amazon");
  assert.equal(merchantName(""), "Unknown merchant");
});

test("a decision on one charge changes that charge and nothing else", () => {
  const first = withId();
  const second = withId({ transaction_date: "2026-03-09" });
  const decisions = setTransactionDecision(emptyDecisions(), first, { category: "Groceries" });
  assert.equal(decisionFor(decisions, first).category, "Groceries");
  assert.equal(decisionFor(decisions, second).category, "");
  assert.equal(countDecisions(decisions), 1);
});

test("a decision on a charge outranks a decision on its merchant", () => {
  const first = withId();
  let decisions = setMerchantDecision(emptyDecisions(), "COFFEE SHOP", { category: "Restaurant" });
  decisions = setTransactionDecision(decisions, first, { category: "Groceries" });
  const forFirst = decisionFor(decisions, first);
  assert.equal(forFirst.category, "Groceries");
  assert.equal(forFirst.fromMerchant, false);
  // A sibling with no decision of its own follows the merchant.
  const sibling = withId({ transaction_date: "2026-03-11" });
  assert.equal(decisionFor(decisions, sibling).category, "Restaurant");
  assert.equal(decisionFor(decisions, sibling).fromMerchant, true);
});

test("marking a charge not spending hides it without deleting the decision", () => {
  const first = withId();
  const decisions = setTransactionDecision(emptyDecisions(), first, { hidden: true });
  assert.equal(decisionFor(decisions, first).hidden, true);
  // Restoring is removing the decision, not a second flag.
  assert.equal(decisionFor(removeDecision(decisions, "tx", first.tx_id), first).hidden, false);
});

test("a note is stored beside the category and cleared when emptied", () => {
  const first = withId();
  let decisions = setTransactionDecision(emptyDecisions(), first, { category: "Groceries", note: "split with Sam" });
  assert.equal(decisionFor(decisions, first).note, "split with Sam");
  decisions = setTransactionDecision(decisions, first, { note: "" });
  assert.equal(decisionFor(decisions, first).note, "");
  assert.equal(decisionFor(decisions, first).category, "Groceries");
});

test("renaming a category changes the label everywhere it is shown", () => {
  const decisions = setCategoryRename(emptyDecisions(), "Merchandise", "Household");
  assert.equal(renameCategory(decisions, "Merchandise"), "Household");
  assert.equal(renameCategory(decisions, "Gas"), "Gas");
  // Renaming back to the built-in name drops the entry rather than looping.
  assert.equal(countDecisions(setCategoryRename(decisions, "Merchandise", "Merchandise")), 0);
  assert.equal(renameCategory(clearCategoryRename(decisions, "Merchandise"), "Merchandise"), "Merchandise");
});

test("a renamed category keeps the colour of the name it came from", () => {
  const decisions = setCategoryRename(emptyDecisions(), "Merchandise", "Household");
  // Without the rename, "Household" is a brand-new name and takes a fallback
  // colour. The rename makes it wear the colour the chart already used.
  assert.equal(colorForCategory(decisions, "Household", 0), colorForCategory(decisions, "Merchandise", 0));
  assert.notEqual(colorForCategory(emptyDecisions(), "Household", 0), colorForCategory(emptyDecisions(), "Merchandise", 0));
});

test("decisions survive a round trip through the downloaded file", () => {
  const first = withId();
  let decisions = setTransactionDecision(emptyDecisions(), first, { category: "Groceries", note: "hello" });
  decisions = setMerchantDecision(decisions, "SHELL OIL", { hidden: true });
  decisions = setCategoryRename(decisions, "Merchandise", "Household");

  const payload = JSON.parse(JSON.stringify(exportDecisions(decisions)));
  assert.equal(payload.kind, "decisions");
  assert.equal(payload.version, DECISION_VERSION);
  // No statement data in the file, only the decisions and their snapshots.
  assert.equal(JSON.stringify(payload).includes("source_file"), false);

  const back = importDecisions(payload);
  assert.equal(back.ok, true);
  assert.deepEqual(back.decisions, decisions);
});

test("a hand-edited or broken file loads what it can and counts the rest", () => {
  const result = importDecisions({
    tx: {
      good: { category: "Groceries", hidden: false },
      empty: { category: "", hidden: false },
      broken: "not an object",
    },
    category: { Merchandise: "Household", Gas: "Gas" },
  });
  assert.equal(result.ok, true);
  assert.equal(Object.keys(result.decisions.tx).length, 1);
  assert.equal(Object.keys(result.decisions.category).length, 1);
  assert.equal(result.dropped, 3);
  // Something that is not a decisions file at all is refused.
  assert.equal(importDecisions({ hello: "world" }).ok, false);
  assert.equal(importDecisions(null).ok, false);
});

test("a decision whose charge vanished is reported, not reapplied", () => {
  const first = withId();
  const decisions = setTransactionDecision(emptyDecisions(), first, { category: "Groceries" });
  const orphans = orphanedTransactions(decisions, []);
  assert.equal(orphans.length, 1);
  assert.equal(orphans[0].category, "Groceries");
});

test("a reworded charge is re-linked only when the match is unambiguous", () => {
  const first = withId();
  const decisions = setTransactionDecision(emptyDecisions(), first, { category: "Groceries" });
  const orphan = orphanedTransactions(decisions, [])[0];

  const reworded = assignTransactionIds([
    row({ description: "COFFEE SHOP NEW" }),
  ])[0];
  const relinked = relinkDecision(decisions, orphan, [reworded]);
  assert.ok(relinked);
  assert.equal(decisionFor(relinked, reworded).category, "Groceries");

  const ambiguous = assignTransactionIds([
    row({ description: "COFFEE SHOP A" }),
    row({ description: "COFFEE SHOP B" }),
  ]);
  assert.equal(relinkDecision(decisions, orphan, ambiguous), null);
});

test("the same charge on two cards gets two identities", () => {
  const onQuicksilver = withId({ card: "Quicksilver", card_last4: "4412" });
  const onJourney = withId({ card: "Journey", card_last4: "8890" });
  assert.notEqual(onQuicksilver.tx_id, onJourney.tx_id);
  const decisions = setTransactionDecision(emptyDecisions(), onQuicksilver, { category: "Groceries" });
  assert.equal(decisionFor(decisions, onJourney).category, "");
});

test("two identical charges on one card get different identities", () => {
  const rows = assignTransactionIds([row(), row()]);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].tx_id, rows[1].tx_id);
});

test("identity survives a re-upload, a rename and an extra file", () => {
  const text = [
    "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit",
    "2026-03-04,2026-03-05,4412,COFFEE SHOP,Dining,5.00,",
    "2026-03-06,2026-03-07,4412,CHIPOTLE 2210,Dining,15.90,",
    "",
  ].join("\n");
  const extra = [
    "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit",
    "2026-04-02,2026-04-03,4412,SHELL OIL,Gas/Automotive,40.00,",
    "",
  ].join("\n");

  const once = assignTransactionIds(
    importStatementFiles([["Quicksilver.csv", text]]).transactions,
  );
  const renamed = assignTransactionIds(
    importStatementFiles([["my export.csv", text]]).transactions,
  );
  const plusExtra = assignTransactionIds(
    importStatementFiles([
      ["Quicksilver.csv", text],
      ["april.csv", extra],
    ]).transactions,
  );

  const ids = (rows) => new Set(rows.map((r) => r.tx_id));
  const onceIds = ids(once);
  assert.deepEqual([...onceIds].filter((id) => !ids(renamed).has(id)), []);
  assert.deepEqual([...onceIds].filter((id) => !ids(plusExtra).has(id)), []);
});

test("hidden decisions are left out of the loaded rows and totals", () => {
  const rows = assignTransactionIds(
    importStatementFiles([
      [
        "Quicksilver.csv",
        [
          "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit",
          "2026-03-04,2026-03-05,4412,COFFEE SHOP,Dining,5.00,",
          "2026-03-06,2026-03-07,4412,CHIPOTLE 2210,Dining,15.90,",
          "",
        ].join("\n"),
      ],
    ]).transactions,
  );
  const coffee = rows.find((r) => r.description === "COFFEE SHOP");
  const decisions = setTransactionDecision(emptyDecisions(), coffee, { hidden: true });

  const without = loadTransactions({ rows, decisions, useMerchantRules: true });
  assert.equal(without.length, 1);
  assert.equal(without[0].description, "CHIPOTLE 2210");

  const withAll = loadTransactions({ rows, decisions: null, useMerchantRules: true });
  assert.equal(withAll.length, 2);
});

test("a decided category wins over the merchant patterns", () => {
  const rows = assignTransactionIds(
    importStatementFiles([
      [
        "Quicksilver.csv",
        [
          "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit",
          "2026-03-04,2026-03-05,4412,CHIPOTLE 2210,Dining,15.90,",
          "",
        ].join("\n"),
      ],
    ]).transactions,
  );
  const [chipotle] = rows;
  assert.equal(loadTransactions({ rows, useMerchantRules: true })[0].category, "Restaurant");
  const decisions = setTransactionDecision(emptyDecisions(), chipotle, { category: "Groceries" });
  assert.equal(loadTransactions({ rows, decisions, useMerchantRules: true })[0].category, "Groceries");
});

test("a renamed category reaches the loaded rows", () => {
  const rows = assignTransactionIds(
    importStatementFiles([
      [
        "Quicksilver.csv",
        [
          "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit",
          "2026-03-04,2026-03-05,4412,HOBBY LOBBY,Merchandise,65.39,",
          "",
        ].join("\n"),
      ],
    ]).transactions,
  );
  // HOME DEPOT is a merchant pattern of its own, so use a plain merchandise
  // row and check the built-in name first.
  const plain = loadTransactions({ rows, useMerchantRules: true });
  assert.equal(plain[0].category, "Merchandise");
  const decisions = setCategoryRename(emptyDecisions(), "Merchandise", "Household");
  const loaded = loadTransactions({ rows, decisions, useMerchantRules: true });
  assert.equal(loaded[0].category, "Household");
});

test("the changes list names every kind of decision", () => {
  const first = withId();
  let decisions = setTransactionDecision(emptyDecisions(), first, { category: "Groceries" });
  decisions = setMerchantDecision(decisions, "SHELL OIL", { hidden: true });
  decisions = setCategoryRename(decisions, "Merchandise", "Household");
  const rows = listDecisions(decisions);
  assert.deepEqual(rows.map((r) => r.kind).sort(), ["category", "merchant", "tx"]);
});

test("an empty or unreadable store opens clean rather than throwing", () => {
  assert.deepEqual(normalizeDecisions(null).decisions, emptyDecisions());
  assert.deepEqual(normalizeDecisions("nonsense").decisions, emptyDecisions());
  assert.deepEqual(normalizeDecisions([]).decisions, emptyDecisions());
  assert.equal(countDecisions(null), 0);
});
