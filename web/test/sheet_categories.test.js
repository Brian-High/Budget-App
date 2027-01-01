/** The sheet and the Filters switches offer display categories, never bank text.
 *
 * A real statement carries labels like "Transportation-Auto Services" and
 * "Merchandise & Supplies-Hardware Supplies". Those must be mapped to the names
 * the charts use before they are offered, or the visitor is asked to choose
 * between strings that mean nothing and that no chart will ever show.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ONE_OFFS,
  aggregate,
  normalizeCategory,
} from "../js/plot_categories.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { CATEGORY_COLORS, categoryColor } from "../js/palette.js";
import { setCategoryRename, emptyDecisions } from "../js/decisions.js";
import { editSheetHtml, sheetCategories } from "../js/decisions_view.js";
import { categoryList, sheetCategoryList } from "../js/category_list.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

/** The bank labels in the screenshot Brian sent. */
const BANK_LABELS = [
  "Entertainment-Other Entertainment",
  "Merchandise & Supplies-Hardware Supplies",
  "Transportation-Auto Services",
  "Restaurant-Restaurant",
  "Insurance-Auto Insurance",
];

/** The display categories the app knows, as the sheet builds them. */
const DISPLAY = [
  ONE_OFFS,
  "Groceries",
  "Restaurant",
  "Gas",
  "Merchandise",
  "Amazon",
  "Home improvement",
  "Outdoor",
  "Entertainment",
  "Travel",
  "Auto",
  "Subscriptions",
  "Services",
  "Health",
  "Insurance",
  "Education",
  "Fees & interest",
  "Other",
];

test("bank labels map to the display categories the charts use", () => {
  assert.equal(normalizeCategory("Entertainment-Other Entertainment"), "Entertainment");
  assert.equal(normalizeCategory("Merchandise & Supplies-Hardware Supplies"), "Merchandise");
  assert.equal(normalizeCategory("Transportation-Auto Services"), "Gas");
  assert.equal(normalizeCategory("Restaurant-Restaurant"), "Restaurant");
  assert.equal(normalizeCategory("Insurance-Auto Insurance"), "Insurance");
  assert.equal(normalizeCategory("Insurance"), "Insurance");
});

test("every bank label maps to a category the sheet actually offers", () => {
  for (const label of BANK_LABELS) {
    const mapped = normalizeCategory(label);
    assert.ok(DISPLAY.includes(mapped), `${label} maps to "${mapped}", which is not a display category`);
  }
});

test("the sheet never offers a raw bank label", () => {
  // The list is built from display categories; a bank label must not survive
  // into it even when the statements are full of them.
  const offered = sheetCategories(DISPLAY, emptyDecisions(), "Groceries");
  for (const name of offered) {
    assert.ok(!/-/.test(name) || name === "One-offs" || name === "Fees & interest",
      `"${name}" looks like a bank label`);
  }
  for (const label of BANK_LABELS) {
    assert.ok(!offered.includes(label), `the sheet offers the raw label "${label}"`);
  }
});

test("One-offs comes first, and a new category is always reachable", () => {
  const offered = sheetCategories(DISPLAY, emptyDecisions(), "");
  assert.equal(offered[0], ONE_OFFS);
  // The sheet renders the "New category…" row itself; this checks the list it
  // is appended to is not empty and ordered.
  assert.ok(offered.length > 5);
});

test("a category the visitor renamed is offered under its new name", () => {
  const decisions = setCategoryRename(emptyDecisions(), "Merchandise", "Household");
  const offered = sheetCategories(["Merchandise", "Groceries"], decisions, "");
  assert.ok(offered.includes("Household"), "the rename is offered");
  // sheetCategories does not rename; the caller passes display names. The
  // rename map is what supplies them, so check that too.
  assert.equal(decisions.category.Merchandise, "Household");
});

test("the current category is in the list and marked as current", () => {
  const offered = sheetCategories(DISPLAY, emptyDecisions(), "Insurance");
  assert.ok(offered.includes("Insurance"));
  const html = editSheetHtml({
    row: {
      tx_id: "t1",
      description: "STATE FARM INSURANCE",
      transaction_date: "2026-04-30",
      amount: "237.45",
      card: "Quicksilver",
      picked: "Insurance",
    },
    categories: offered,
    decisions: emptyDecisions(),
    current: "Insurance",
    hidden: false,
    note: "",
    merchantCount: 1,
    scopeToMerchant: false,
  });
  assert.match(html, /class="cat-opt current picked"/);
  assert.match(html, /data-pick-category="Insurance"/);
  // The charge's own category is shown, not its bank label.
  assert.ok(!html.includes("Insurance-Auto Insurance"));
});

test("each category gets its own palette colour, not one repeated swatch", () => {
  const html = editSheetHtml({
    row: {
      tx_id: "t1",
      description: "STATE FARM INSURANCE",
      transaction_date: "2026-04-30",
      amount: "237.45",
      card: "Quicksilver",
      picked: "Insurance",
    },
    categories: DISPLAY,
    decisions: emptyDecisions(),
    current: "Insurance",
    hidden: false,
    note: "",
    merchantCount: 1,
    scopeToMerchant: false,
  });
  const swatches = [...html.matchAll(/class="sheet-swatch" style="background:(#[0-9a-f]{6})"/gi)].map(
    (m) => m[1].toLowerCase(),
  );
  assert.equal(swatches.length, DISPLAY.length);
  // The named categories all have their own colour; the check is that the list
  // is not one flat colour, which is what the bug looked like.
  assert.ok(new Set(swatches).size > 10, `only ${new Set(swatches).size} distinct swatches`);
  for (const name of ["Groceries", "Restaurant", "Gas", "Insurance"]) {
    const index = DISPLAY.indexOf(name);
    assert.equal(swatches[index], CATEGORY_COLORS[name].toLowerCase(), `${name} swatch`);
  }
});

test("a category the data invented still gets a colour of its own", () => {
  // Two unknown names must not both land on the first ramp colour.
  const a = categoryColor("Widgets", 0);
  const b = categoryColor("Gadgets", 1);
  assert.notEqual(a, b);
});

test("the Filters switches use the same display categories as the sheet", () => {
  // One list feeds both, so a category a visitor can file a charge under is a
  // category they can switch off. Checked by building the two lists from the
  // same rows and decisions rather than by reading the app's source: the point
  // is the shared list, not the function name it happens to be called through.
  const decisions = setCategoryRename(emptyDecisions(), "Merchandise", "Household");
  const rows = [{ category: "Transportation-Auto Services" }];
  const display = categoryList({ rows, decisions });
  const sheet = sheetCategoryList({ rows, decisions, current: "Household" });
  assert.deepEqual(sheet, display, "the sheet offers exactly the switch list");
});

test("the switch list normalises before it offers anything", () => {
  const rows = [
    { category: "Transportation-Auto Services" },
    { category: "Insurance-Auto Insurance" },
  ];
  const offered = categoryList({ rows, decisions: emptyDecisions() });
  assert.ok(offered.includes("Gas"), "a bank label is offered as its display category");
  assert.ok(offered.includes("Insurance"));
  for (const name of offered) {
    assert.ok(!/-/.test(name) || name === "One-offs" || name === "Fees & interest",
      `"${name}" looks like a raw bank label`);
  }
  assert.ok(!offered.includes("Uncategorized"), "the absence of a category is not a category");
});

test("choosing a category maps the charge to it, whatever its bank label said", () => {
  // The pipeline: a bank label normalises to Insurance, so filing it as
  // Insurance is the same category the charts would have given it.
  const mapped = normalizeCategory("Insurance-Auto Insurance");
  assert.equal(mapped, "Insurance");
  // And the aggregate the chart builds puts it there, not in Other.
  const rows = [{ category: mapped, amount: 237.45, month: "2026-04" }];
  const [categories, totals] = aggregate(rows);
  assert.equal(totals.Insurance, 237.45);
  assert.equal(totals.Other, undefined);
  assert.ok(categories.includes("Insurance"));
});
