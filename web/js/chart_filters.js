/** Shared chart-filter helpers for the static dashboard. */

import { INCOME, REFUND, REPAYMENT, TRANSFER, flowForRow } from "./flow.js";

export function resolveSelectedCards(selectedCards, cards) {
  if (selectedCards == null) return [...cards];
  const available = new Set(cards);
  return selectedCards.filter((card) => available.has(card));
}

export function cardSetFromSelection(selectedCards, cards) {
  if (!cards.length) return null;
  return new Set(resolveSelectedCards(selectedCards, cards));
}

/**
 * True when the visitor changed something away from the default view.
 *
 * The default is "Year to date" with every card on, so that is not "active";
 * otherwise the Filters badge would be lit on a first, untouched visit.
 */
export function filtersAreActive({ preset, selectedCards, cards, categoriesOff = false }) {
  const selected = resolveSelectedCards(selectedCards, cards);
  const cardsNarrowed = cards.length > 0 && selected.length < cards.length;
  // Switching a category off counts as a filter. One-offs starting off does
  // not: ``categoriesOff`` is the visitor's own switch, not the default.
  return preset !== "ytd" || cardsNarrowed || Boolean(categoriesOff);
}

export function matchingSpendRows(rows, { cards = null, dateRange = null, flows = null, isOff = null } = {}) {
  // The switch test. With none passed, the row's own mark is the answer, which
  // is what ``loadTransactions`` wrote when it was read.
  const off = (row) => (isOff ? isOff(row) : Boolean(row.categoryOff));
  return rows.filter((row) => {
    const card = String(row.card || "").trim();
    if (!card) return false;
    if (cards && (!cards.size || !cards.has(card))) return false;
    // Credits count here: a refund is part of the month it landed in, and
    // leaving it out would make this count disagree with the totals beside it.
    if (Number(row.amount) === 0) return false;
    // A switched-off category is out of the totals, so it is out of this count
    // too; otherwise the caption would promise more than the charts show. The
    // caller passes the switch test because only it knows how a row's category
    // resolves — a decision, a bank label, a flow.
    if (off(row)) return false;
    if (dateRange && !dateRange.containsIso(row.transaction_date)) return false;
    // The count beside the charts has to agree with the charts: a transfer or
    // income is not in the totals, so it is not in this count. Money moved into
    // a brokerage is not spending either — unless the Investing switch puts it
    // in, which shows up as the row being counted above. A repayment *is* in the
    // totals, as a negative against the category it repays, so it counts.
    if (flows) {
      const flow = flowForRow(flows, row);
      if (flow && (flow.kind === TRANSFER || flow.kind === INCOME || flow.kind === REFUND)) return false;
      if (flow && flow.kind === REPAYMENT && !String(flow.repaymentFor || "").trim()) return false;
    }
    return true;
  });
}
