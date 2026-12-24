/** Category normalization, filtering, and aggregation. Mirrors plot_categories.py. */

import { matchMerchantRule, refineCategory } from "./merchant_rules.js";
import { shouldDropVenmoPayback } from "./import_mapping.js";

export const CORE_CATEGORIES = ["Gas", "Groceries", "Restaurant"];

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
  ["fees", "Fees & interest"],
  ["education", "Other"],
  ["miscellaneous", "Other"],
];

export const GROUP_ORDER = [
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
  "Uncategorized",
];

export const GROUP_COLORS = {
  Groceries: "#2ca02c",
  Restaurant: "#ff7f0e",
  Gas: "#d62728",
  Merchandise: "#1f77b4",
  Amazon: "#ff9900",
  "Home improvement": "#8c564b",
  Outdoor: "#98df8a",
  Entertainment: "#9467bd",
  Travel: "#17becf",
  Auto: "#7f7f7f",
  Subscriptions: "#e377c2",
  Services: "#bcbd22",
  Health: "#aec7e8",
  Insurance: "#c49c94",
  Education: "#dbdb8d",
  "Fees & interest": "#c7c7c7",
  Other: "#9edae5",
  Uncategorized: "#d62728",
};

export const EXTRA_COLORS = [
  "#393b79",
  "#637939",
  "#8c6d31",
  "#843c39",
  "#7b4173",
  "#5254a3",
  "#6b6ecf",
];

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
  if (GROUP_COLORS[group]) return GROUP_COLORS[group];
  return EXTRA_COLORS[index % EXTRA_COLORS.length];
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

export function loadTransactions({
  cards = null,
  normalize = true,
  useMerchantRules = true,
  dateRange = null,
  rows = [],
  dropVenmoPaybacks = false,
} = {}) {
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
    if (amount <= 0) continue;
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
    if (useMerchantRules && normalize) {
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
    loaded.push({
      card,
      month: String(txDate).slice(0, 7),
      date: txDate,
      amount,
      category,
      raw_category: rawCat,
      description,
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
} = {}) {
  const bankRows = loadTransactions({
    cards,
    normalize: true,
    useMerchantRules: false,
    dateRange,
    rows,
    dropVenmoPaybacks,
  });
  const refinedRows = loadTransactions({
    cards,
    normalize: true,
    useMerchantRules: true,
    dateRange,
    rows,
    dropVenmoPaybacks,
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
