/** Every category the app offers, in the order it offers them.
 *
 * One list feeds the Filters switches, the edit sheet's category list, the
 * series sheet and the "Your changes" chips. It used to be built inside the
 * app from a fixed built-in list plus whatever the statements happened to say,
 * which had two holes a visitor could fall into:
 *
 *   - a category created in the sheet ("+ New category…") lives only in the
 *     decisions record. Nothing in the statements names it, so the Filters
 *     panel — which read the statement rows — never showed it, and a visitor
 *     who made one could file a charge under it and still not switch it off.
 *   - a category that exists only through a saved answer — a merchant rule, a
 *     repeating-payment rule, a renamed one, or one carried in by an imported
 *     backup — had the same problem: no statement row named it either.
 *
 * The list is therefore the union of the built-in names, the names the loaded
 * rows use, and every name the decisions mention (an answer, a rename's target,
 * a name the visitor invented, a switched-off name). A name is kept even when
 * nothing is filed under it in the visible date range: a switch that appears and
 * disappears as the range moves is a switch the visitor cannot rely on, and "0"
 * is a useful answer.
 */

import { renameCategory } from "./decisions.js";
import { ONE_OFFS, normalizeCategory } from "./plot_categories.js";
import { sheetCategories } from "./decisions_view.js";

/** The categories the app offers whether or not any charge uses them. */
export const BUILT_IN_CATEGORIES = [
  // The two answers that are not ordinary spending sit together at the top:
  // a one-off purchase (the case a visitor reaches for most) and money moved
  // into a brokerage. Both are reachable in one tap from anywhere in the list.
  "One-offs",
  "Investing",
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
  // The categories a bank account brings that a card statement rarely does. Rent
  // belongs here rather than only in the statement's own rows: the sample pays
  // its rent through Venmo, so "Rent" is a category the visitor needs to reach
  // for a payment the bank filed as a wallet send.
  "Rent",
  "Utilities",
  "Venmo & Zelle",
  "Checks",
  "Other",
];

/** Not a category: the sheet's way of saying "no answer", kept out of the lists. */
export const NO_CATEGORY = "No category";

/** A name that is an answer rather than the absence of one. */
function isRealCategory(name) {
  const label = String(name || "").trim();
  return Boolean(label) && label !== "Uncategorized" && label !== NO_CATEGORY;
}

/**
 * Every name a set of decisions mentions, renamed to how it is shown.
 *
 * A decision's own category, a rename's new name, a merchant rule's, a series
 * rule's: each is a category the visitor can see somewhere in the app, so each
 * needs a switch. The switched-off names are included too, so a stored switch
 * for a category the current statements do not mention still has a row.
 */
export function categoriesFromDecisions(decisions) {
  const out = [];
  const add = (name) => {
    const label = String(name || "").trim();
    if (isRealCategory(label)) out.push(renameCategory(decisions, label));
  };
  for (const value of Object.values(decisions?.tx || {})) {
    add(value?.category);
    // A repayment names the category it pays back, so it is a category the
    // visitor can see and file under too.
    add(value?.repaymentFor);
  }
  for (const value of Object.values(decisions?.merchant || {})) add(value?.category);
  for (const value of Object.values(decisions?.series || {})) {
    add(value?.category);
    add(value?.repaymentFor);
  }
  for (const value of Object.values(decisions?.category || {})) add(value);
  // Categories the visitor invented in the sheet. Nothing in the statements or
  // in a rule names these, so this is the only place they survive a reload.
  for (const name of decisions?.known || []) add(name);
  // The switch lists are already display names: a visitor switched off what the
  // panel showed them.
  for (const name of decisions?.categories?.off || []) add(name);
  for (const name of decisions?.categories?.on || []) add(name);
  return out;
}

/**
 * The display categories the app offers anywhere it asks for one.
 *
 * ``rows`` are the loaded statements. Bank wording ("Transportation-Auto
 * Services") is normalised before it is offered, and anything that normalises
 * to nothing recognisable is left out rather than shown raw.
 *
 * The order is: One-offs, then the visitor's own categories, then the built-in
 * ones, then anything else the statements use.
 *
 * One-offs is first because it is the case a visitor reaches for most. Their own
 * categories come next for the same reason, and one more: the list is long
 * enough to scroll, so a category they just made would otherwise be at the
 * bottom of it, past a dozen built-ins they never touch. A name they chose is
 * the one they are looking for.
 */
export function categoryList({ rows = [], decisions = null } = {}) {
  const seen = new Set();
  const out = [];
  const push = (name) => {
    const label = String(name || "").trim();
    if (!isRealCategory(label) || seen.has(label)) return;
    seen.add(label);
    out.push(label);
  };

  push(renameCategory(decisions, ONE_OFFS));

  // The visitor's own categories next, in the order they made them: a name they
  // invented, then any name only a saved answer mentions. A name they chose is
  // the one they are looking for, and the list is long enough to scroll, so it
  // belongs above the dozen built-ins they never touch.
  for (const name of decisions?.known || []) push(renameCategory(decisions, name));
  for (const name of categoriesFromDecisions(decisions)) push(name);

  for (const name of BUILT_IN_CATEGORIES) {
    if (name === ONE_OFFS) continue;
    push(renameCategory(decisions, name));
  }
  // Anything the statements use that is not in the built-in list, in the
  // display form the charts use.
  for (const row of rows || []) {
    push(renameCategory(decisions, normalizeCategory(row?.category)));
  }
  return out;
}

/**
 * The list the edit sheet offers: every display category, plus the one this
 * charge currently has.
 *
 * The current category is added even when it is not in the display list, so a
 * charge whose category the visitor renamed, or one the data invented, still
 * shows as selected rather than appearing to have no category at all.
 */
export function sheetCategoryList({ rows = [], decisions = null, current = "" } = {}) {
  return sheetCategories(categoryList({ rows, decisions }), decisions, current);
}
