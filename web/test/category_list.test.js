/** Every category that exists gets a switch in Filters.
 *
 * The bug this pins: a category made in the edit sheet ("+ New category…") — or
 * one that only a saved answer mentions — was offered in the sheet's own list
 * but never in the Filters panel, because that panel was built from the built-in
 * names plus whatever the statement rows happened to say. Nothing in a statement
 * names a category the visitor invented, so its switch could not exist, and a
 * charge filed under it could not be switched off.
 *
 * The fix is one list, built from the built-in names, the loaded rows and the
 * decisions together, used by the sheet, the switches and the "Your changes"
 * chips. These tests exercise that list directly, then run the real pipeline to
 * show the switch and the arithmetic agree.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { addCategory, emptyDecisions, setCategoryRename, setMerchantDecision, setSeriesDecision, setTransactionDecision } from "../js/decisions.js";
import { categoryList, categoriesFromDecisions, sheetCategoryList, BUILT_IN_CATEGORIES } from "../js/category_list.js";
import { allCategoriesOn, disableCategory, disabledCategories, pruneSwitches, renameInSwitches } from "../js/category_toggles.js";
import { assignTransactionIds } from "../js/dedupe.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import { CORE_CATEGORIES, ONE_OFFS, aggregate, loadTransactions } from "../js/plot_categories.js";
import { buildSpendAnalyzerModel } from "../js/spend_analyzer.js";
import { matchingSpendRows } from "../js/chart_filters.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

const ALWAYS = [...CORE_CATEGORIES, ONE_OFFS];

/** One month, one charge in each of three categories. */
function rows() {
  const text = [
    "Date,Description,Amount,Category",
    "03/02/2026,WHOLEFDS MKT 102,100.00,Merchandise",
    "03/06/2026,SHELL OIL 12991,40.00,Gas/Automotive",
    "03/20/2026,DELTA AIR LINES,900.00,One-offs",
    "",
  ].join("\n");
  return assignTransactionIds(importStatementFiles([["2026 Amex.csv", text]]).transactions);
}

function load(decisions, switches) {
  return loadTransactions({
    rows: rows(),
    useMerchantRules: true,
    decisions,
    disabled: disabledCategories(switches ?? allCategoriesOn()),
  });
}

test("a category created in the sheet appears in the list the switches are built from", () => {
  // Before the charge is filed under it: the name alone is enough.
  const decisions = addCategory(emptyDecisions(), "Pets");
  const names = categoryList({ rows: rows(), decisions });
  assert.ok(names.includes("Pets"), "a new category is offered before anything uses it");
  // And it is still first-of-the-extras, not lost among the built-ins.
  assert.equal(names[0], ONE_OFFS);
});

test("a category created in the sheet and filed on a charge is offered and counted", () => {
  const row = rows()[0];
  let decisions = addCategory(emptyDecisions(), "Pets");
  decisions = setTransactionDecision(decisions, row, { category: "Pets" });
  const names = categoryList({ rows: rows(), decisions });
  assert.ok(names.includes("Pets"));

  // The switch works: filing it is a category, and switching it off takes the
  // charge out of the arithmetic without dropping the charge.
  const on = load(decisions, allCategoriesOn());
  const [cats, totals] = aggregate(on, { always: ALWAYS });
  assert.ok(cats.includes("Pets"), "the chart counts the new category");
  assert.equal(totals.Pets, 100);

  const off = load(decisions, disableCategory(allCategoriesOn(), "Pets"));
  assert.equal(off.length, on.length, "the charge is still listed");
  assert.equal(off.filter((entry) => entry.categoryOff).length, 1);
  const [offCats, offTotals] = aggregate(off, { always: ALWAYS });
  assert.equal(offTotals.Pets || 0, 0, "nothing is counted under it");
  assert.equal(offCats.includes("Pets"), false, "and it is out of the chart's own list");
});

test("a new category with no charges in range is still offered, at zero", () => {
  // The visitor makes a category, then looks at a month that has none of it. The
  // switch has to stay put: one that appears and disappears as the date range
  // moves is a switch that cannot be relied on.
  const decisions = addCategory(emptyDecisions(), "Pets");
  const names = categoryList({ rows: [], decisions });
  assert.ok(names.includes("Pets"), "offered with no rows at all");

  const loaded = load(decisions, allCategoriesOn());
  const [, totals] = aggregate(loaded, { always: ALWAYS });
  // Nothing is filed under it, so it is not in the chart's own totals — the
  // chart lists what is counted — but the switch list still offers it.
  assert.equal(totals.Pets, undefined);
  assert.ok(categoryList({ rows: rows(), decisions }).includes("Pets"));
});

test("a category that only a merchant rule mentions is offered", () => {
  const decisions = setMerchantDecision(emptyDecisions(), "SHELL OIL", { category: "Pets" });
  const names = categoryList({ rows: rows(), decisions });
  assert.ok(names.includes("Pets"), "a merchant rule's answer is a category");
});

test("a category that only a repeating-payment rule mentions is offered", () => {
  const series = {
    id: "venmo-rent",
    payeeKey: "VENMO PAYMENT TO R ELLISON",
    amountCents: 185000,
    lowCents: 175000,
    highCents: 195000,
    day: 2,
    window: 4,
  };
  const decisions = setSeriesDecision(emptyDecisions(), series, { category: "Housing" });
  const names = categoryList({ rows: rows(), decisions });
  assert.ok(names.includes("Housing"), "a series rule's answer is a category");
});

test("the category a repayment pays back is offered", () => {
  // A repayment names the category it belongs against; that category is one the
  // visitor can see and file under, so it needs a switch like any other.
  const decisions = setTransactionDecision(emptyDecisions(), rows()[0], {
    flow: "repayment",
    repaymentFor: "Rent",
  });
  assert.equal(decisions.tx[rows()[0].tx_id].repaymentFor, "Rent");
  assert.ok(categoryList({ rows: rows(), decisions }).includes("Rent"));
});

test("a category carried in by an imported backup is offered", () => {
  // Nothing in these statements says "Housing"; the backup does.
  const decisions = { ...emptyDecisions(), known: ["Housing"] };
  assert.ok(categoryList({ rows: rows(), decisions }).includes("Housing"));
  // A rename carried in by a backup is offered under its new name.
  const renamed = setCategoryRename(emptyDecisions(), "Merchandise", "Household");
  const names = categoryList({ rows: rows(), decisions: renamed });
  assert.ok(names.includes("Household"));
  assert.ok(!names.includes("Merchandise"), "the old name is not offered beside the new one");
});

test("every name a decision mentions is found, renamed to how it is shown", () => {
  let decisions = emptyDecisions();
  decisions = setTransactionDecision(decisions, rows()[0], { category: "Pets" });
  decisions = setMerchantDecision(decisions, "SHELL OIL", { category: "Pets" });
  decisions = setCategoryRename(decisions, "Merchandise", "Household");
  decisions = { ...decisions, known: ["Hobby"] };
  const names = categoriesFromDecisions(decisions);
  assert.ok(names.includes("Pets"));
  assert.ok(names.includes("Household"));
  assert.ok(names.includes("Hobby"));
});

test("the sheet offers exactly what the switches offer, plus the current category", () => {
  const decisions = addCategory(emptyDecisions(), "Pets");
  const display = categoryList({ rows: rows(), decisions });
  assert.deepEqual(sheetCategoryList({ rows: rows(), decisions, current: "" }), display);
  // A charge filed under a category the list does not know still shows it as
  // current, so it is never silently unfiled.
  const withCurrent = sheetCategoryList({ rows: rows(), decisions, current: "Something Else" });
  assert.deepEqual(withCurrent, [...display, "Something Else"]);
  // "No category" is not a category and is not offered by the list itself.
  assert.ok(!display.includes("No category"));
});

test("the built-in categories are all still offered, in their own order", () => {
  const names = categoryList({ rows: [], decisions: emptyDecisions() });
  for (const name of BUILT_IN_CATEGORIES) {
    assert.ok(names.includes(name), `${name} is missing`);
  }
  assert.deepEqual(names, BUILT_IN_CATEGORIES, "nothing extra, in the built-in order");
});

test("the visitor's own categories come before the built-in ones", () => {
  // The switch list scrolls, so a category the visitor just made has to be near
  // the top: below a dozen built-ins is where a name they chose goes missing.
  const decisions = addCategory(emptyDecisions(), "Pets");
  const names = categoryList({ rows: rows(), decisions });
  assert.equal(names[0], ONE_OFFS, "One-offs still leads");
  assert.equal(names[1], "Pets", "their own category is next");
  assert.ok(names.indexOf("Pets") < names.indexOf("Groceries"));
  // A rename's new name counts as theirs too.
  const renamed = setCategoryRename(emptyDecisions(), "Merchandise", "Household");
  const withRename = categoryList({ rows: rows(), decisions: renamed });
  assert.equal(withRename[1], "Household");
  assert.ok(withRename.indexOf("Household") < withRename.indexOf("Groceries"));
});

test("a rename carries the switch the visitor gave the category", () => {
  // Merchandise switched off, then renamed: the answer follows the name.
  const switches = disableCategory(allCategoriesOn(), "Merchandise");
  const moved = renameInSwitches(switches, "Merchandise", "Household");
  assert.deepEqual(moved.off, ["Household"]);
  assert.equal(disabledCategories(moved).has("Household"), true);
  assert.equal(disabledCategories(moved).has("Merchandise"), false);
  // A default-off category keeps its "on" override under the new name.
  const onOneOffs = renameInSwitches({ off: [], on: [ONE_OFFS] }, ONE_OFFS, "Extras");
  assert.deepEqual(onOneOffs.on, ["Extras"]);
  assert.equal(disabledCategories(onOneOffs).has("Extras"), false);
});

test("a rename keeps the switch through the whole pipeline", () => {
  // A charge the merchant rules leave alone, so the rename is the only thing
  // that moves it.
  const text = [
    "Date,Description,Amount,Category",
    "03/04/2026,CORNER STORE 44,100.00,Merchandise",
    "",
  ].join("\n");
  const plain = assignTransactionIds(importStatementFiles([["2026 Amex.csv", text]]).transactions);
  const decisions = setCategoryRename(emptyDecisions(), "Merchandise", "Household");
  let switches = renameInSwitches(disableCategory(allCategoriesOn(), "Merchandise"), "Merchandise", "Household");
  switches = pruneSwitches(switches, categoryList({ rows: plain, decisions }));
  assert.deepEqual(switches.off, ["Household"]);

  const read = (chosen) =>
    loadTransactions({ rows: plain, useMerchantRules: true, decisions, disabled: disabledCategories(chosen) });

  // Switched off under the new name: the charge is still listed and editable,
  // and nothing is counted under it.
  const off = read(switches);
  const [offCats, offTotals] = aggregate(off, { always: ALWAYS });
  assert.equal(offCats.includes("Household"), false, "the switch came with the name");
  assert.equal(offTotals.Household || 0, 0);
  assert.equal(off.filter((entry) => entry.category === "Household").length, 1);

  // Switched back on, the same charge counts under the new name.
  const on = read(allCategoriesOn());
  const [onCats, onTotals] = aggregate(on, { always: ALWAYS });
  assert.ok(onCats.includes("Household"));
  assert.equal(onTotals.Household, 100);
  assert.equal(onTotals.Merchandise || 0, 0, "nothing is left under the old name");
});

test("removing the last use of a category drops its switch instead of leaving it dangling", () => {
  const decisions = addCategory(emptyDecisions(), "Pets");
  let switches = disableCategory(allCategoriesOn(), "Pets");
  // While the category exists, the switch is kept.
  assert.deepEqual(pruneSwitches(switches, categoryList({ rows: rows(), decisions })).off, ["Pets"]);
  // With the category gone, so is the switch: nothing offers it any more, and a
  // stored entry would keep counting as a change the visitor cannot find.
  const gone = pruneSwitches(switches, categoryList({ rows: rows(), decisions: emptyDecisions() }));
  assert.deepEqual(gone.off, []);
  assert.equal(disabledCategories(gone).has("Pets"), false);
});

test("pruning keeps the defaults and every switch that still has a category", () => {
  const names = categoryList({ rows: rows(), decisions: emptyDecisions() });
  const switches = { off: ["Gas", "Ghost"], on: [ONE_OFFS, "Phantom"] };
  const pruned = pruneSwitches(switches, names);
  assert.deepEqual(pruned.off, ["Gas"]);
  assert.deepEqual(pruned.on, [ONE_OFFS]);
});

test("a switched-off new category is out of the totals, the analyzer and the count", () => {
  const row = rows()[0];
  let decisions = addCategory(emptyDecisions(), "Pets");
  decisions = setTransactionDecision(decisions, row, { category: "Pets" });
  const switches = disableCategory(allCategoriesOn(), "Pets");

  const loaded = load(decisions, switches);
  const model = buildSpendAnalyzerModel({ rows: loaded, month: "2026-03", today: "2026-04-02" });
  assert.equal(model.breakdown.some((entry) => entry.name === "Pets"), false);
  assert.equal(model.monthTotal, 940, "the 100 filed as Pets is left out");
  assert.equal(matchingSpendRows(loaded, { cards: new Set(["Amex"]) }).length, 2);
});

test("a new category's switch survives the decisions round trip a backup makes", async () => {
  const { exportDecisions, importDecisions, normalizeDecisions } = await import("../js/decisions.js");
  const row = rows()[0];
  let decisions = addCategory(emptyDecisions(), "Pets");
  decisions = setTransactionDecision(decisions, row, { category: "Pets" });
  decisions = normalizeDecisions({
    ...decisions,
    categories: disableCategory(allCategoriesOn(), "Pets"),
  }).decisions;

  const payload = JSON.parse(JSON.stringify(exportDecisions(decisions)));
  assert.deepEqual(payload.decisions.known, ["Pets"], "the invented category travels in the file");

  const back = importDecisions(payload);
  assert.equal(back.ok, true);
  assert.deepEqual(back.decisions.known, ["Pets"]);
  assert.deepEqual(back.decisions.categories.off, ["Pets"]);
  // And the list the switches are built from still offers it on the other side.
  assert.ok(categoryList({ rows: rows(), decisions: back.decisions }).includes("Pets"));
});

test("a category invented in the sheet keeps its name through a rename", () => {
  // The invented name is what the rename is keyed by, so renaming it shows the
  // new name and un-renaming puts the old one back. Nothing is lost either way,
  // which is the promise the sheet makes about its own categories.
  let decisions = addCategory(emptyDecisions(), "Pets");
  decisions = setCategoryRename(decisions, "Pets", "Animals");
  assert.ok(categoryList({ rows: [], decisions }).includes("Animals"));
  assert.ok(!categoryList({ rows: [], decisions }).includes("Pets"), "the old name is not offered beside the new one");
  assert.deepEqual(decisions.known, ["Pets"], "the invented name is what the rename is keyed by");
  // Undoing the rename puts it back under its own name.
  decisions = setCategoryRename(decisions, "Pets", "");
  const names = categoryList({ rows: [], decisions });
  assert.ok(names.includes("Pets"), "the invented name is back");
  assert.ok(!names.includes("Animals"));
});

test("the repayment picker lists the categories the sheet lists, custom ones included", async () => {
  // "What it pays back" is a category picker like any other, so it reads the
  // same list. A category the visitor made has to be choosable there too, or a
  // repayment can only be filed against a built-in name.
  const { editSheetHtml, repaymentTargetHtml } = await import("../js/decisions_view.js");
  const decisions = addCategory(emptyDecisions(), "Pets");
  const categories = sheetCategoryList({ rows: rows(), decisions, current: "Groceries" });

  const picker = repaymentTargetHtml({ repaymentFor: "", categories });
  assert.match(picker, /data-pick-repayment="Pets"/, "a custom category is a repayment target");
  assert.match(picker, /data-pick-repayment="Rent"/, "and so is a built-in one");

  const sheet = editSheetHtml({
    row: {
      tx_id: "t1",
      description: "VENMO PAYMENT FROM J KIM",
      transaction_date: "2026-01-03",
      amount: "-925.00",
      card: "Checking",
      picked: "Groceries",
    },
    categories,
    decisions,
    current: "Groceries",
    hidden: false,
    note: "",
    merchantCount: 1,
    scopeToMerchant: false,
    incoming: true,
    decidedFlow: "repayment",
  });
  const targets = [...sheet.matchAll(/data-pick-repayment="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(targets.includes("Pets"), "the sheet's own picker offers it too");
  // Exactly the sheet's list, in its order (the attribute is HTML-escaped).
  const unescape = (name) => name.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  assert.deepEqual(targets.map(unescape), categories, "and offers exactly the sheet's list, in its order");
});

test("a repayment filed against a custom category survives the round trip", async () => {
  const { exportDecisions, importDecisions, normalizeDecisions } = await import("../js/decisions.js");
  const row = rows()[0];
  let decisions = addCategory(emptyDecisions(), "Pets");
  decisions = setTransactionDecision(decisions, row, { flow: "repayment", repaymentFor: "Pets" });
  decisions = normalizeDecisions({ ...decisions, categories: disableCategory(allCategoriesOn(), "Pets") }).decisions;

  const payload = JSON.parse(JSON.stringify(exportDecisions(decisions)));
  const back = importDecisions(payload);
  assert.equal(back.ok, true);
  assert.equal(back.decisions.tx[row.tx_id].repaymentFor, "Pets");
  // The target is a category the switch list still offers on the other side.
  assert.ok(categoryList({ rows: rows(), decisions: back.decisions }).includes("Pets"));
});
