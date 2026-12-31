/** Monthly spending by card. Mirrors plot_spending.py. */

import { shouldDropVenmoPayback } from "./import_mapping.js";
import { INCOME, TRANSFER, flowForRow } from "./flow.js";
import { decisionFor, displayedCategory } from "./decisions.js";
import { isCategoryOff } from "./category_toggles.js";
import { normalizeCategory } from "./plot_categories.js";
import { AVG_COLOR, MA_COLOR, SERIES_COLORS, cardColor as paletteCardColor } from "./palette.js";

export const CARD_ORDER = ["Amex", "Discover", "Journey", "Quicksilver", "Venmo", "Venmo paybacks"];
export const EXTRA_COLORS = SERIES_COLORS;
export { AVG_COLOR, MA_COLOR };
export const VENMO_PAYBACKS_CARD = "Venmo paybacks";
export const VENMO_SOURCE_CARDS = new Set(["venmo"]);

export function cardColor(card, index) {
  return paletteCardColor(card, index);
}

export function monthLabel(ym) {
  const [y, m] = String(ym).split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(m) - 1]} ${y.slice(2)}`;
}

export function loadMonthlyByCard({
  cards = null,
  dateRange = null,
  venmoPaybacks = false,
  rows = [],
  dropVenmoPaybacks = false,
  decisions = null,
  disabled = null,
  flows = null,
} = {}) {
  const data = {};
  const seenCards = new Set();
  let wantVenmo = cards == null || [...cards].some((c) => VENMO_SOURCE_CARDS.has(String(c).toLowerCase()));
  if (cards && cards.has(VENMO_PAYBACKS_CARD)) wantVenmo = true;

  for (const row of rows) {
    const card = String(row.card || "").trim();
    if (!card) continue;
    // A transfer between the owner's own accounts is not spending on either
    // side, so a card payment and the bank's debit for it both stay out. Income
    // stays out too. A merchant refund does not: it is negative on the card and
    // nets against the month it landed in, which is what "what did I spend in
    // March" means once the return arrived.
    if (flows) {
      const flow = flowForRow(flows, row);
      if (flow && (flow.kind === TRANSFER || flow.kind === INCOME)) continue;
    }
    const amount = Number(row.amount);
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
    if (decisionFor(decisions, row).hidden) continue;
    // A switched-off category is left out of the card totals too.
    if (isCategoryOff(disabled, displayedCategory(decisions, row, normalizeCategory))) continue;
    const month = String(txDate).slice(0, 7);
    const isVenmo = VENMO_SOURCE_CARDS.has(card.toLowerCase());

    if (venmoPaybacks && isVenmo && wantVenmo) {
      if (amount > 0) {
        if (!(cards && ![...cards].some((c) => VENMO_SOURCE_CARDS.has(String(c).toLowerCase())))) {
          if (!data[month]) data[month] = {};
          data[month].Venmo = (data[month].Venmo || 0) + amount;
          seenCards.add("Venmo");
        }
      } else if (amount < 0) {
        if (!data[month]) data[month] = {};
        data[month][VENMO_PAYBACKS_CARD] = (data[month][VENMO_PAYBACKS_CARD] || 0) + amount;
        seenCards.add(VENMO_PAYBACKS_CARD);
      }
      continue;
    }

    if (cards && !cards.has(card)) {
      if (!(isVenmo && [...cards].some((c) => VENMO_SOURCE_CARDS.has(String(c).toLowerCase())))) {
        continue;
      }
    }
    // Credits are kept: a refund reduces the month it landed in, which is what
    // "what did I spend in March" means once the return arrived.
    if (!Number.isFinite(amount) || amount === 0) continue;
    if (!data[month]) data[month] = {};
    data[month][card] = (data[month][card] || 0) + amount;
    seenCards.add(card);
  }

  if (!Object.keys(data).length) {
    throw new Error("No transactions matched the filters.");
  }

  const months = Object.keys(data).sort();
  const cardNames = CARD_ORDER.filter((c) => seenCards.has(c));
  cardNames.push(...[...seenCards].filter((c) => !cardNames.includes(c)).sort());
  const out = {};
  for (const m of months) out[m] = { ...data[m] };
  return [months, cardNames, out];
}

export function monthlyTotals(months, cardNames, data) {
  return months.map((m) => cardNames.reduce((sum, c) => sum + (data[m]?.[c] || 0), 0));
}

export function movingAverage(values, window) {
  if (window < 1) throw new Error("window must be >= 1");
  const out = [];
  for (let i = 0; i < values.length; i += 1) {
    if (i + 1 < window) out.push(null);
    else {
      const chunk = values.slice(i + 1 - window, i + 1);
      out.push(chunk.reduce((a, b) => a + b, 0) / window);
    }
  }
  return out;
}

export function dropEdgePartialMonths(months, data, { rows = [], cards = null, minDays = 20 } = {}) {
  if (!months.length) return [months, data];
  const daysInMonth = {};
  for (const row of rows) {
    const card = String(row.card || "").trim();
    if (cards && !cards.has(card)) continue;
    if (Number(row.amount) === 0) continue;
    const d = row.transaction_date;
    const month = String(d).slice(0, 7);
    if (!daysInMonth[month]) daysInMonth[month] = new Set();
    daysInMonth[month].add(d);
  }
  const drop = new Set();
  for (const edge of [months[0], months[months.length - 1]]) {
    if ((daysInMonth[edge] || new Set()).size < minDays) drop.add(edge);
  }
  const kept = months.filter((m) => !drop.has(m));
  const next = {};
  for (const m of kept) next[m] = data[m];
  return [kept, next];
}

export function listCards(rows) {
  const cards = new Set(rows.map((row) => row.card).filter(Boolean));
  const ordered = CARD_ORDER.filter((c) => cards.has(c));
  ordered.push(...[...cards].filter((c) => !ordered.includes(c)).sort());
  return ordered;
}
