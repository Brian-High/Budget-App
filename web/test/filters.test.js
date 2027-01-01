import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  cardSetFromSelection,
  filtersAreActive,
  matchingSpendRows,
  resolveSelectedCards,
} from "../js/chart_filters.js";
import { decodeCsvBytes } from "../js/csv.js";
import { resolvePreset } from "../js/date_ranges.js";
import { buildFlowModel } from "../js/flow.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { loadTransactions } from "../js/plot_categories.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

function sampleRows() {
  const files = ["2026 Journey.csv", "2026 Discover.csv", "2026 Amex.csv"].map((name) => {
    const data = readFileSync(new URL(`../sample/${name}`, import.meta.url));
    return [name, decodeCsvBytes(data)];
  });
  return importStatementFiles(files, {}).transactions;
}

test("null card selection means every card, empty means none", () => {
  const cards = ["Amex", "Discover", "Journey"];
  assert.deepEqual(resolveSelectedCards(null, cards), cards);
  assert.deepEqual(resolveSelectedCards([], cards), []);
  assert.deepEqual([...cardSetFromSelection(["Discover"], cards)], ["Discover"]);
  assert.equal(cardSetFromSelection([], cards).size, 0);
});

test("the default view is not 'active', so the badge stays dark on a first visit", () => {
  const cards = ["Amex", "Discover", "Journey"];
  assert.equal(filtersAreActive({ preset: "ytd", selectedCards: cards, cards }), false);
  assert.equal(filtersAreActive({ preset: "ytd", selectedCards: null, cards }), false);
});

test("active-filter state includes any non-default range or a narrowed card selection", () => {
  const cards = ["Amex", "Discover", "Journey"];
  assert.equal(filtersAreActive({ preset: "all", selectedCards: cards, cards }), true);
  assert.equal(filtersAreActive({ preset: "last_month", selectedCards: cards, cards }), true);
  assert.equal(filtersAreActive({ preset: "ytd", selectedCards: ["Amex"], cards }), true);
  assert.equal(filtersAreActive({ preset: "ytd", selectedCards: [], cards }), true);
});

test("sample date and card filters change the matching transaction count", () => {
  const rows = sampleRows();
  const cards = [...new Set(rows.map((row) => row.card))].sort();
  // The flow model is what makes a card payment not spending, so the count is
  // asked with it, as the app does.
  const flows = buildFlowModel({ rows });
  const all = matchingSpendRows(rows, { cards: new Set(cards), flows });
  const lastMonth = matchingSpendRows(rows, {
    cards: new Set(cards),
    flows,
    dateRange: resolvePreset("last_month", "2026-12-24"),
  });
  const withoutAmex = matchingSpendRows(rows, {
    cards: new Set(cards.filter((card) => card !== "Amex")),
    flows,
  });
  const none = matchingSpendRows(rows, { cards: new Set(), flows });
  // 793 = the three card statements' purchases: 829 parsed rows less the 36
  // "payment received" credits, which are transfers.
  assert.equal(all.length, 793);
  assert.ok(lastMonth.length > 0 && lastMonth.length < all.length);
  assert.ok(withoutAmex.length > 0 && withoutAmex.length < all.length);
  assert.equal(none.length, 0);
  assert.equal(
    loadTransactions({
      rows,
      cards: new Set(cards.filter((card) => card !== "Amex")),
      normalize: true,
      useMerchantRules: true,
      dropVenmoPaybacks: false,
      flows,
    }).length,
    withoutAmex.length,
  );
});
