/** Shared chart-filter helpers for the static dashboard. */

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

export function matchingSpendRows(rows, { cards = null, dateRange = null } = {}) {
  return rows.filter((row) => {
    // A bank account's rows are imported and listed, but they are not spending
    // yet, so they are not in this count either.
    if (String(row.account_kind ?? "") === "bank") return false;
    const card = String(row.card || "").trim();
    if (!card) return false;
    if (cards && (!cards.size || !cards.has(card))) return false;
    // Credits count here: a refund is part of the month it landed in, and
    // leaving it out would make this count disagree with the totals beside it.
    if (Number(row.amount) === 0) return false;
    // A switched-off category is out of the totals, so it is out of this count
    // too; otherwise the caption would promise more than the charts show.
    if (row.categoryOff) return false;
    if (dateRange && !dateRange.containsIso(row.transaction_date)) return false;
    return true;
  });
}
