/** Category normalization, filtering, and aggregation. Mirrors plot_categories.py. */

import { matchMerchantRule, refineCategory } from "./merchant_rules.js";
import { shouldDropVenmoPayback } from "./import_mapping.js";
import { BANK, isBankRow } from "./bank_accounts.js";
import { INCOME, INVESTING, REFUND, REPAYMENT, SPENDING, TRANSFER, UNMATCHED_PAYMENT_CATEGORY, flowForRow } from "./flow.js";
import { decisionFor, renameCategory } from "./decisions.js";
import { defaultDisabledCategories, isCategoryOff } from "./category_toggles.js";
import { CATEGORY_COLORS, SERIES_COLORS, categoryColor } from "./palette.js";

export const CORE_CATEGORIES = ["Gas", "Groceries", "Restaurant"];

/**
 * A category that always exists, for the one-off purchase — a flight, a couch.
 *
 * It is ordinary spending in every way. What makes it special is only its
 * default: its switch starts off, so a single big purchase does not drown out
 * a typical month. Turning the switch on counts it everywhere like any other
 * category.
 */
export const ONE_OFFS = "One-offs";

/**
 * Money moved into a brokerage or a retirement account.
 *
 * Its switch starts off for the same reason One-offs' does, but for a stronger
 * one: investing is not spending at all. Left on, a transfer to a brokerage
 * would say the visitor spent the money they saved. The switch is there for the
 * visitor who does want to see it in the spending picture.
 */
export const INVESTING_CATEGORY = "Investing";

/** Categories that exist whether or not any charge uses them yet. */
export const ALWAYS_PRESENT_CATEGORIES = [ONE_OFFS];

export function isOneOffs(category) {
  return String(category ?? "") === ONE_OFFS;
}

export function isInvestingCategory(category) {
  return String(category ?? "") === INVESTING_CATEGORY;
}

export const CATEGORY_EXACT = {
  Dining: "Restaurant",
  Merchandise: "Merchandise",
  "Gas/Automotive": "Gas",
  Entertainment: "Entertainment",
  "Health Care": "Health",
  "Other Travel": "Travel",
  Airfare: "Travel",
  "Other Services": "Services",
  Other: "Other",
  "Phone/Cable": "Services",
  Internet: "Services",
  Insurance: "Insurance",
  "Fee/Interest Charge": "Fees & interest",
  Restaurants: "Restaurant",
  Gasoline: "Gas",
  "Travel/ Entertainment": "Entertainment",
  Services: "Services",
  Supermarkets: "Groceries",
  "Home Improvement": "Merchandise",
  Fees: "Fees & interest",
  Interest: "Fees & interest",
  "Payments and Credits": "Other",
  "Awards and Rebate Credits": "Other",
  // Bank statements file their own way. These are the labels the common banks
  // write, mapped onto the display categories the app already has, so a
  // checking account's rent and utilities land beside a card's.
  "Rent/Mortgage": "Rent",
  "Rent or Mortgage": "Rent",
  Mortgage: "Rent",
  Housing: "Rent",
  "Utilities": "Utilities",
  "Bills/Utilities": "Utilities",
  "Electric Utilities": "Utilities",
  "Water/Sewer": "Utilities",
  "Telephone/Cable": "Utilities",
  "Telecom": "Utilities",
  "Venmo/Zelle": "Venmo & Zelle",
  "P2P": "Venmo & Zelle",
  "Check": "Checks",
  "Checks Paid": "Checks",
  "Paper Check": "Checks",
  // A broker's own label for a contribution.
  "Investments": "Investing",
  "Investment": "Investing",
  "Brokerage": "Investing",
  "Retirement": "Investing",
};

export const CATEGORY_RULES = [
  ["groceries", "Groceries"],
  ["pharmacies", "Health"],
  ["restaurant", "Restaurant"],
  ["bar & café", "Restaurant"],
  ["bar & cafe", "Restaurant"],
  ["dining", "Restaurant"],
  ["fuel", "Gas"],
  ["auto services", "Gas"],
  ["transportation", "Gas"],
  ["gasoline", "Gas"],
  ["entertainment", "Entertainment"],
  ["theatrical", "Entertainment"],
  ["attractions", "Entertainment"],
  ["airfare", "Travel"],
  ["airline", "Travel"],
  ["lodging", "Travel"],
  ["travel", "Travel"],
  ["merchandise", "Merchandise"],
  ["clothing", "Merchandise"],
  ["hardware", "Merchandise"],
  ["sporting", "Merchandise"],
  ["wholesale", "Merchandise"],
  ["mail order", "Merchandise"],
  ["internet purchase", "Merchandise"],
  ["internet services", "Services"],
  ["business services", "Services"],
  ["banking", "Services"],
  // "Insurance-Auto Insurance" and the like are Insurance, not a raw label.
  ["insurance", "Insurance"],
  ["fees", "Fees & interest"],
  ["education", "Other"],
  ["miscellaneous", "Other"],
  // A bank's own wording for the things a checking account pays for.
  ["rent", "Rent"],
  ["mortgage", "Rent"],
  ["utilit", "Utilities"],
  ["electric", "Utilities"],
  ["water/sewer", "Utilities"],
  ["venmo", "Venmo & Zelle"],
  ["zelle", "Venmo & Zelle"],
  ["cash app", "Venmo & Zelle"],
  ["paypal", "Venmo & Zelle"],
  ["check", "Checks"],
  ["cheque", "Checks"],
  // Bank wording for a contribution, for the rows the flow reads as investing.
  ["brokerage", "Investing"],
  ["roth ira", "Investing"],
  ["401k", "Investing"],
  ["401(k)", "Investing"],
  ["ira contribution", "Investing"],
];

export const GROUP_ORDER = [
  // Housing and utilities first: they are the bills a checking account pays,
  // and the two largest fixed costs in most months.
  "Rent",
  "Utilities",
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
  "Venmo & Zelle",
  "Checks",
  "Fees & interest",
  // Last of the named groups, and off by default: it is not a cost of living.
  "Investing",
  "Other",
  "Uncategorized",
];

export const GROUP_COLORS = CATEGORY_COLORS;

export const EXTRA_COLORS = SERIES_COLORS;

export function normalizeCategory(raw) {
  const label = String(raw || "").trim();
  if (!label) return "Uncategorized";
  if (Object.prototype.hasOwnProperty.call(CATEGORY_EXACT, label)) {
    return CATEGORY_EXACT[label];
  }
  const lower = label.toLowerCase();
  for (const [needle, group] of CATEGORY_RULES) {
    if (lower.includes(needle)) return group;
  }
  return label;
}

export function colorFor(group, index) {
  return categoryColor(group, index);
}

/**
 * The name a category's colour and legend position are keyed by.
 *
 * Colours and stack order are looked up by category name, so a rename would
 * otherwise hand "Household" an arbitrary colour from the fallback ramp and
 * shuffle the chart. Resolving a rename back to the name it was built from
 * keeps both where they were.
 */
export function categoryBaseName(decisions, name) {
  const map = decisions?.category || {};
  const renamed = new Set(Object.values(map));
  if (!renamed.has(name)) return name;
  for (const [from, to] of Object.entries(map)) {
    if (to === name) return from;
  }
  return name;
}

/** Colour for a category, following any rename back to the built-in name. */
export function colorForCategory(decisions, category, index) {
  return colorFor(categoryBaseName(decisions, category), index);
}

export function monthLabel(ym) {
  const [y, m] = String(ym).split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(m) - 1]} ${y.slice(2)}`;
}

let lastRuleHits = 0;

export function getLastRuleHits() {
  return lastRuleHits;
}

/**
 * The category a row is shown under, before any per-charge decision.
 *
 * One definition, so a raw bank label resolves the same way wherever it is
 * read: the charts, the analyzer and the cash flow. A merchant rule wins over
 * the bank's own label, and "One-offs" written into a statement is an answer.
 *
 * A row filed as Investing is Investing, whatever its description says: the
 * visitor's own answer is the most specific thing there is, and the cash flow
 * reads this to know a charge was filed as an investment by hand.
 */
export function displayCategoryFor(row) {
  const rawCat = String(row?.category || "").trim();
  if (rawCat && isOneOffs(rawCat)) return ONE_OFFS;
  if (rawCat && isInvestingCategory(rawCat)) return INVESTING_CATEGORY;
  return refineCategory(row?.description || "", rawCat, {
    normalizeBank: normalizeCategory,
    useRules: true,
  });
}

export function loadTransactions({
  cards = null,
  normalize = true,
  useMerchantRules = true,
  dateRange = null,
  rows = [],
  dropVenmoPaybacks = false,
  decisions = null,
  disabled = null,
  flows = null,
  includeNonSpending = false,
} = {}) {
  // The switches the visitor has set. With none passed, the defaults apply:
  // One-offs and Investing are off, exactly as a first visit sees them.
  const switchedOff = disabled || defaultDisabledCategories();
  const bankToGroup = (raw) => {
    if (normalize) return normalizeCategory(raw);
    return String(raw || "").trim() || "Uncategorized";
  };

  const loaded = [];
  let ruleHits = 0;
  for (const row of rows) {
    const card = String(row.card || "").trim();
    if (cards && cards.size && !cards.has(card)) continue;
    const amount = Number(row.amount);
    // Credits are kept and subtracted later, so a refund reduces the month it
    // landed in. A decision can still take either kind out of the totals.
    if (!Number.isFinite(amount) || amount === 0) continue;
    const txDate = row.transaction_date;
    if (dateRange && !dateRange.containsIso(txDate)) continue;
    if (dropVenmoPaybacks) {
      if (
        shouldDropVenmoPayback(amount, {
          card,
          source_file: row.source_file || "",
        })
      ) {
        continue;
      }
    }
    const rawCat = String(row.category || "").trim();
    const description = row.description || "";
    let category;
    // A category the visitor wrote into the statement — or into the export that
    // carries their edits — is already an answer. The merchant patterns are a
    // guess for the rows that have none, so they must not overwrite it.
    const stated = rawCat && isOneOffs(rawCat);
    if (stated) {
      category = normalize ? ONE_OFFS : rawCat;
    } else if (useMerchantRules && normalize) {
      // Same answer displayCategoryFor() gives, counted here so the rule-hit
      // tally the parity fixture pins keeps working.
      category = refineCategory(description, rawCat, {
        normalizeBank: normalizeCategory,
        useRules: true,
      });
      if (matchMerchantRule(description)) ruleHits += 1;
    } else if (useMerchantRules && !normalize) {
      const hit = matchMerchantRule(description);
      category = hit || bankToGroup(rawCat);
      if (hit) ruleHits += 1;
    } else {
      category = bankToGroup(rawCat);
    }

    // A decision outranks everything above it: the visitor was looking at the
    // charge, not at the pattern that guessed wrong.
    const decision = decisionFor(decisions, row);
    if (decision.hidden) continue;
    const decided = decision.category ? renameCategory(decisions, decision.category) : "";
    let shown = decided || renameCategory(decisions, category);

    const flow = flows ? flowForRow(flows, row) : null;
    // A repayment is money coming back for something this visitor paid for. It
    // is not spending of its own, so it does not get a category of its own:
    // it lands in the category it repays, as a negative, and reduces that
    // month the way a refund does. Without a target there is nothing to reduce,
    // so it stays out rather than inventing a category for it.
    const repays = flow && flow.kind === REPAYMENT ? String(flow.repaymentFor || "").trim() : "";
    if (repays) {
      shown = renameCategory(decisions, repays);
    } else if (flow && !includeNonSpending) {
      // The flow decides whether this row is spending at all. A transfer between
      // the owner's own accounts, income, and a refund are not new spending, so
      // they are left out of the category totals unless the caller wants every
      // row (the transaction lists do, so nothing disappears from them).
      if (flow.kind === INCOME || flow.kind === REFUND) continue;
      if (flow.kind === TRANSFER) continue;
      if (flow.kind === REPAYMENT) continue;
      // Money moved into a brokerage is filed as Investing and is not spending
      // unless the visitor's Investing switch says otherwise. The row is still
      // loaded and marked, so it stays listed, editable and countable when the
      // switch is turned on.
      if (flow.kind === INVESTING) {
        if (!decided) shown = INVESTING_CATEGORY;
      } else if (flow.unmatchedPayment) {
        // An unmatched card payment is spending, but it is one lump: what the
        // money bought is not in these statements, so it gets its own bucket
        // and never a guessed category.
        shown = decided || UNMATCHED_PAYMENT_CATEGORY;
      }
    }

    loaded.push({
      card,
      month: String(txDate).slice(0, 7),
      date: txDate,
      amount: repays ? -Math.abs(amount) : amount,
      category: shown,
      raw_category: rawCat,
      description,
      tx_id: row.tx_id || "",
      note: decision.note,
      decided: Boolean(decision.category),
      flow: flow ? flow.kind : "",
      flowHint: flow?.hint || "",
      // Money back against a category reads as a credit on that category, so
      // the lists can show it as a negative line rather than as spending.
      repaymentFor: repays,
      // A switched-off category keeps its charges: they are marked here and
      // left out of the arithmetic further down, so the lists can still show
      // them, dimmed, and still let the visitor edit them.
      categoryOff: isCategoryOff(switchedOff, shown),
    });
  }

  if (!loaded.length) {
    throw new Error("No transactions matched the filters.");
  }
  lastRuleHits = ruleHits;
  return loaded;
}

export function dropEdgePartialMonths(rows, minDays = 20) {
  if (!rows.length) return rows;
  const months = [...new Set(rows.map((r) => String(r.month)))].sort();
  const daysInMonth = {};
  for (const r of rows) {
    const month = String(r.month);
    if (!daysInMonth[month]) daysInMonth[month] = new Set();
    daysInMonth[month].add(String(r.date));
  }
  const drop = new Set();
  for (const edge of [months[0], months[months.length - 1]]) {
    if ((daysInMonth[edge] || new Set()).size < minDays) drop.add(edge);
  }
  if (!drop.size) return rows;
  return rows.filter((r) => !drop.has(String(r.month)));
}

export function aggregate(rows, { always = CORE_CATEGORIES } = {}) {
  const totals = {};
  const monthly = {};
  for (const cat of always) totals[cat] = 0;

  for (const r of rows) {
    // A switched-off category is not part of any total, stack or average.
    if (r.categoryOff) continue;
    const cat = String(r.category);
    const month = String(r.month);
    const amount = Number(r.amount);
    totals[cat] = (totals[cat] || 0) + amount;
    if (!monthly[month]) monthly[month] = {};
    monthly[month][cat] = (monthly[month][cat] || 0) + amount;
  }

  const months = Object.keys(monthly).sort();
  for (const m of months) {
    for (const cat of always) {
      if (monthly[m][cat] == null) monthly[m][cat] = 0;
    }
  }

  const categories = Object.keys(totals).sort((a, b) => {
    if (totals[b] !== totals[a]) return totals[b] - totals[a];
    return a < b ? -1 : a > b ? 1 : 0;
  });
  for (const cat of [...always].reverse()) {
    if (!categories.includes(cat)) continue;
    categories.splice(categories.indexOf(cat), 1);
    let insertAt = categories.findIndex((c) => totals[c] <= totals[cat]);
    if (insertAt < 0) insertAt = categories.length;
    categories.splice(insertAt, 0, cat);
  }

  const monthlyOut = {};
  for (const m of months) monthlyOut[m] = { ...monthly[m] };
  return [categories, { ...totals }, months, monthlyOut];
}

export function orderStackCategories(categories, totals) {
  const preferred = GROUP_ORDER.filter((c) => c in totals);
  const rest = categories.filter((c) => !preferred.includes(c));
  preferred.sort((a, b) => totals[b] - totals[a]);
  rest.sort((a, b) => totals[b] - totals[a]);
  return preferred.concat(rest);
}

export function pickPlotCategories(stackOrder, totals, topN, always = CORE_CATEGORIES) {
  const alwaysSet = new Set(always);
  const core = always.filter((c) => c in totals || stackOrder.includes(c));
  const nonCore = stackOrder.filter((c) => !alwaysSet.has(c));
  const slotsLeft = Math.max(0, Number(topN) - core.length);
  const topRest = nonCore.slice(0, slotsLeft);
  const remainder = nonCore.slice(slotsLeft);

  const coreOrdered = GROUP_ORDER.filter((c) => core.includes(c));
  for (const c of core) {
    if (!coreOrdered.includes(c)) coreOrdered.push(c);
  }
  const topRestSorted = [...topRest].sort((a, b) => (totals[b] || 0) - (totals[a] || 0));
  return [coreOrdered.concat(topRestSorted), remainder];
}

export function categoriesRolledIntoOther(
  categories,
  totals,
  topN,
  always = CORE_CATEGORIES,
) {
  const stackOrder = orderStackCategories(categories, totals);
  const [top, remainder] = pickPlotCategories(stackOrder, totals, topN, always);
  const detail = remainder.map((c) => ({
    category: c,
    total: Math.round((totals[c] || 0) * 100) / 100,
  }));
  detail.sort((a, b) => b.total - a.total);
  return [top, remainder, detail];
}

export function foldRemainderIntoOther(top, remainder, totals, monthly, months) {
  if (!remainder.length) {
    const plotCats = [...top];
    const barTotals = Object.fromEntries(plotCats.map((c) => [c, totals[c] || 0]));
    const monthlyPlot = {};
    for (const m of months) {
      monthlyPlot[m] = Object.fromEntries(plotCats.map((c) => [c, monthly[m]?.[c] || 0]));
    }
    return [plotCats, barTotals, monthlyPlot, false];
  }

  const topWithoutOther = top.filter((c) => c !== "Other");
  const otherWasNamed = top.includes("Other");
  let otherTotal = remainder.reduce((sum, c) => sum + (totals[c] || 0), 0);
  if (otherWasNamed) otherTotal += totals.Other || 0;

  const plotCats = topWithoutOther.concat(["Other"]);
  const barTotals = Object.fromEntries(topWithoutOther.map((c) => [c, totals[c] || 0]));
  barTotals.Other = otherTotal;

  const monthlyPlot = {};
  for (const m of months) {
    const bucket = Object.fromEntries(topWithoutOther.map((c) => [c, monthly[m]?.[c] || 0]));
    let otherM = remainder.reduce((sum, c) => sum + (monthly[m]?.[c] || 0), 0);
    if (otherWasNamed) otherM += monthly[m]?.Other || 0;
    bucket.Other = otherM;
    monthlyPlot[m] = bucket;
  }
  return [plotCats, barTotals, monthlyPlot, true];
}

export function buildRuleReport({
  cards = null,
  dateRange = null,
  rows = [],
  dropVenmoPaybacks = false,
  flows = null,
} = {}) {
  const bankRows = loadTransactions({
    cards,
    normalize: true,
    useMerchantRules: false,
    dateRange,
    rows,
    dropVenmoPaybacks,
    flows,
  });
  const refinedRows = loadTransactions({
    cards,
    normalize: true,
    useMerchantRules: true,
    dateRange,
    rows,
    dropVenmoPaybacks,
    flows,
  });

  const bankTotals = {};
  const refinedTotals = {};
  const transitions = {};
  const transitionDollars = {};

  for (let i = 0; i < bankRows.length; i += 1) {
    const b = bankRows[i];
    const r = refinedRows[i];
    const bc = String(b.category);
    const rc = String(r.category);
    const amt = Number(b.amount);
    bankTotals[bc] = (bankTotals[bc] || 0) + amt;
    refinedTotals[rc] = (refinedTotals[rc] || 0) + amt;
    if (bc !== rc) {
      const key = `${bc}\u0001${rc}`;
      transitions[key] = (transitions[key] || 0) + 1;
      transitionDollars[key] = (transitionDollars[key] || 0) + amt;
    }
  }

  const ranked = Object.entries(transitionDollars).sort((a, b) => b[1] - a[1]);
  return {
    bank_totals: bankTotals,
    refined_totals: refinedTotals,
    transitions: ranked.map(([key, dollars]) => {
      const [src, dst] = key.split("\u0001");
      return { from: src, to: dst, count: transitions[key], dollars };
    }),
    rule_hits: lastRuleHits,
  };
}
