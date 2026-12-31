/** Transaction filters that match chart bar values for click-to-expand drill-down. */

import { VENMO_SOURCE_CARDS } from "./plot_spending.js";
import { INCOME, REFUND, TRANSFER, flowForRow } from "./flow.js";
import { decisionFor, displayedCategory } from "./decisions.js";
import { isCategoryOff } from "./category_toggles.js";
import { normalizeCategory } from "./plot_categories.js";

export function sumAmounts(rows) {
  return rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
}

export function plotCategoryMembers(plotCategory, named = [], remainder = []) {
  if (plotCategory !== "Other") return [plotCategory];
  const members = [...remainder];
  if (named.includes("Other")) members.push("Other");
  if (!members.length) members.push("Other");
  return members;
}

export function transactionsForCategories(rows, categories) {
  const wanted = categories instanceof Set ? categories : new Set(categories);
  return rows.filter((row) => wanted.has(String(row.category)));
}

export function transactionsForPlotCategory(rows, plotCategory, named, remainder) {
  return transactionsForCategories(rows, plotCategoryMembers(plotCategory, named, remainder));
}

export function transactionsForMonth(rows, month) {
  const key = String(month);
  return rows.filter((row) => String(row.month || String(row.date || row.transaction_date || "").slice(0, 7)) === key);
}

export function transactionsForMonthCategory(rows, month, plotCategory, named, remainder) {
  return transactionsForPlotCategory(transactionsForMonth(rows, month), plotCategory, named, remainder);
}

export function transactionsForCard(rows, card) {
  const wanted = String(card);
  return rows.filter((row) => String(row.card) === wanted);
}

export function transactionsForMonthCard(rows, month, card) {
  return transactionsForCard(transactionsForMonth(rows, month), card);
}

export function cardSpendTransactions(
  rows,
  { cards = null, dateRange = null, decisions = null, disabled = null, flows = null } = {},
) {
  const loaded = [];
  for (const row of rows) {
    const card = String(row.card || "").trim();
    // The drill-down shows what the chart counts, so a transfer or income is
    // left out of it for the same reason it is left out of the chart.
    if (flows) {
      const flow = flowForRow(flows, row);
      if (flow && (flow.kind === TRANSFER || flow.kind === INCOME || flow.kind === REFUND)) continue;
    }
    if (!card) continue;
    const amount = Number(row.amount);
    const txDate = row.transaction_date;
    if (dateRange && !dateRange.containsIso(txDate)) continue;
    if (cards && !cards.has(card)) {
      const isVenmo = VENMO_SOURCE_CARDS.has(card.toLowerCase());
      if (!(isVenmo && [...cards].some((name) => VENMO_SOURCE_CARDS.has(String(name).toLowerCase())))) {
        continue;
      }
    }
    if (decisionFor(decisions, row).hidden) continue;
    if (isCategoryOff(disabled, displayedCategory(decisions, row, normalizeCategory))) continue;
    if (!Number.isFinite(amount) || amount === 0) continue;
    loaded.push({
      card,
      month: String(txDate).slice(0, 7),
      date: txDate,
      amount,
      description: row.description || "",
      category: String(row.category || "").trim(),
      tx_id: row.tx_id || "",
      note: decisionFor(decisions, row).note,
    });
  }
  return loaded;
}

export function keepMonths(rows, months) {
  const keep = months instanceof Set ? months : new Set(months);
  return rows.filter((row) => keep.has(String(row.month || String(row.date || "").slice(0, 7))));
}

export function sortTransactions(rows, mode = "date") {
  const copy = [...rows];
  if (mode === "amount") {
    copy.sort((a, b) => {
      const delta = (Number(b.amount) || 0) - (Number(a.amount) || 0);
      if (delta) return delta;
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
    return copy;
  }
  copy.sort((a, b) => {
    const delta = String(b.date || "").localeCompare(String(a.date || ""));
    if (delta) return delta;
    return (Number(b.amount) || 0) - (Number(a.amount) || 0);
  });
  return copy;
}

export function monthTitle(ym) {
  const [year, month] = String(ym).split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const label = names[Number(month) - 1] || month;
  return year ? `${label} ${year}` : label;
}

export function formatTxDate(value) {
  const iso = String(value || "").slice(0, 10);
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return iso;
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(match[2]) - 1]} ${Number(match[3])}`;
}
