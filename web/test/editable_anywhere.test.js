/** Every place a transaction is shown must let the visitor change it.
 *
 * This is the guard against a new view quietly rendering charges nobody can
 * edit. Each render path below is exercised for real and the markup is checked
 * for the edit control, so adding a view without one fails here.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assignTransactionIds } from "../js/dedupe.js";
import { emptyDecisions, setTransactionDecision } from "../js/decisions.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { CORE_CATEGORIES, ONE_OFFS, aggregate, loadTransactions } from "../js/plot_categories.js";
import { loadMonthlyByCard } from "../js/plot_spending.js";
import { buildAveragesChartModel, buildCardChartModel, buildCategoryChartModel } from "../js/chart_models.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";
import { analyzerTxRows, spendAnalyzerHtml } from "../js/spend_analyzer_view.js";
import { transactionListHtml } from "../js/tx_list.js";
import { cardSpendTransactions } from "../js/drilldown.js";
import { hiddenListHtml } from "../js/decisions_view.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];
const ALWAYS = [...CORE_CATEGORIES, ONE_OFFS];

/** The sample statements, numbered, as the app loads them. */
function rows() {
  const files = SAMPLE_FILES.map((name) => [
    name,
    readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
  ]);
  return assignTransactionIds(importStatementFiles(files).transactions);
}

/** Everything the pages hand to a transaction list. */
function loaded() {
  return loadTransactions({ rows: rows(), useMerchantRules: true });
}

/** Every tx-row in a markup string must carry the edit affordances. */
function assertEditable(html, label) {
  // ``tx-row`` is the row; ``tx-rows`` is the container it sits in.
  const rowsInHtml = html.match(/class="tx-row(?:\s[^"]*)?"/g) || [];
  assert.ok(rowsInHtml.length > 0, `${label}: no transaction rows rendered at all`);
  const editButtons = html.match(/data-tx-edit="/g) || [];
  const rowButtons = html.match(/data-tx-open="/g) || [];
  assert.equal(
    editButtons.length,
    rowsInHtml.length,
    `${label}: ${rowsInHtml.length} rows but ${editButtons.length} edit buttons`,
  );
  assert.equal(
    rowButtons.length,
    rowsInHtml.length,
    `${label}: ${rowsInHtml.length} rows but ${rowButtons.length} tappable rows`,
  );
}

/**
 * Every path that renders a charge, each producing markup. A new view belongs
 * in this list, and the test then holds it to the same rule.
 */
function renderPaths() {
  const rowsIn = loaded();
  const txRows = rowsIn.filter((row) => row.tx_id);
  const [categories, totals, months, monthly] = aggregate(rowsIn, { always: ALWAYS });
  const categoryModel = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
  });
  const averagesModel = buildAveragesChartModel(categories, totals, months, monthly, {
    topN: 8,
    always: ALWAYS,
    today: "2026-12-24",
  });
  const [cardMonths, cardNames, cardData] = loadMonthlyByCard({ rows: rows() });
  const cardModel = buildCardChartModel(cardMonths, cardNames, cardData, { window: 3 });
  const analyzer = buildSpendAnalyzerModel({ rows: rowsIn, today: "2026-12-24" });
  const month = analyzer.selected;
  const monthRows = analyzerTxRows({ model: analyzer, rows: rowsIn });
  const categoryRow = analyzer.breakdown.find((row) => row.name === "Groceries");
  // The Merchant tab groups on the description, so ask it for a real merchant.
  const merchantModel = buildSpendAnalyzerModel({ rows: rowsIn, tab: "merchant", today: "2026-12-24" });
  const merchantName = merchantModel.breakdown[0].name;
  const cardRows = cardSpendTransactions(rows(), {});

  return {
    "spend analyzer month drill-down": transactionListHtml({
      rows: monthRows,
      heading: analyzer.monthName,
      listId: "sa-month-tx-list",
      showCategory: true,
    }),
    "spend analyzer category row": transactionListHtml({
      rows: analyzerTxRows({ model: analyzer, rows: rowsIn, tab: "category", name: categoryRow?.name }),
      heading: categoryRow?.name || "Category",
      listId: "sa-row-tx-list",
    }),
    "spend analyzer merchant row": transactionListHtml({
      rows: analyzerTxRows({ model: merchantModel, rows: rowsIn, tab: "merchant", name: merchantName }),
      heading: merchantName,
      listId: "sa-row-tx-list",
      showCategory: true,
    }),
    "category bar drill-down": transactionListHtml({
      rows: txRows.filter((row) => row.category === "Groceries"),
      heading: "Groceries",
      listId: "hbar-tx",
    }),
    "stacked chart segment inspect": transactionListHtml({
      rows: txRows.filter((row) => row.month === month),
      heading: month,
      listId: "inspect-tx",
      showCategory: true,
    }),
    "cards tab drill-down": transactionListHtml({
      rows: cardRows,
      heading: "Amex",
      listId: "inspect-tx",
    }),
    "averages bar drill-down": transactionListHtml({
      rows: txRows.filter((row) => row.category === "Groceries"),
      heading: "Groceries",
      listId: "hbar-tx",
    }),
    "credits": transactionListHtml({
      rows: txRows.filter((row) => Number(row.amount) < 0),
      heading: "Credits",
      listId: "inspect-tx",
    }),
    "category off rows": transactionListHtml({
      rows: txRows.map((row) => ({ ...row, categoryOff: true })),
      heading: "Switched off",
      listId: "inspect-tx",
    }),
  };
}

test("every render path for a transaction carries the edit control", () => {
  const paths = renderPaths();
  const names = Object.keys(paths);
  assert.ok(names.length >= 9, `expected every known view, got ${names.length}`);
  for (const [label, html] of Object.entries(paths)) {
    assertEditable(html, label);
  }
});

test("the analyzer sheet itself renders editable charges when a row is open", () => {
  const rowsIn = loaded();
  const analyzer = buildSpendAnalyzerModel({ rows: rowsIn, today: "2026-12-24" });
  const monthRows = analyzerTxRows({ model: analyzer, rows: rowsIn });
  const html = spendAnalyzerHtml({
    model: analyzer,
    monthOpen: true,
    monthTxHtml: transactionListHtml({ rows: monthRows, listId: "sa-month-tx-list" }),
    rowName: null,
    rowTxHtml: "",
  });
  assertEditable(html, "spend analyzer section");
});

test("the not-spending list offers a way into the sheet for each charge", () => {
  const rowsIn = loaded();
  const first = rowsIn.find((row) => row.tx_id);
  const decisions = setTransactionDecision(emptyDecisions(), first, { hidden: true });
  const html = hiddenListHtml({
    entries: [
      {
        kind: "charge",
        decisionKind: "tx",
        key: first.tx_id,
        label: first.description,
        detail: "a hidden charge",
      },
    ],
    hiddenCategories: [],
    decisions,
  });
  assert.match(html, /data-tx-edit="/, "a hidden charge can be opened and changed");
});

test("a list can opt out of editing, and only by saying so", () => {
  const rowsIn = loaded().filter((row) => row.tx_id);
  const html = transactionListHtml({ rows: rowsIn, editable: false });
  assert.equal((html.match(/data-tx-edit="/g) || []).length, 0);
  // The default is editable, so a new view that forgets the flag is editable
  // rather than silently read-only.
  const defaulted = transactionListHtml({ rows: rowsIn });
  assert.ok((defaulted.match(/data-tx-edit="/g) || []).length > 0);
});

test("every call site that renders charges leaves editing on", () => {
  // A static check over the source, so a call site added later is caught even
  // if the test above is not extended.
  const files = ["../app.js", "../js/chart_view.js", "../js/decisions_view.js"];
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const calls = source.match(/transactionListHtml\(\{[\s\S]*?\n\s*\}\)/g) || [];
    for (const call of calls) {
      assert.ok(
        !/editable:\s*false/.test(call),
        `${file}: a transaction list is rendered read-only:\n${call.slice(0, 160)}`,
      );
    }
  }
});

test("a merchant row offers recategorizing the whole merchant", () => {
  const rowsIn = loaded();
  const analyzer = buildSpendAnalyzerModel({ rows: rowsIn, tab: "merchant", today: "2026-12-24" });
  const name = analyzer.breakdown[0].name;
  const html = spendAnalyzerHtml({
    model: analyzer,
    rowName: name,
    rowTxHtml: `<button type="button" data-sa-merchant="${name}">Recategorize all from this merchant</button>`,
  });
  assert.match(html, /data-sa-merchant="/);
});
