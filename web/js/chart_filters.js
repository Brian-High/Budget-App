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

export function filtersAreActive({ preset, selectedCards, cards, keepPartial }) {
  const selected = resolveSelectedCards(selectedCards, cards);
  const cardsNarrowed = cards.length > 0 && selected.length < cards.length;
  return preset !== "all" || cardsNarrowed || Boolean(keepPartial);
}

export function matchingSpendRows(rows, { cards = null, dateRange = null } = {}) {
  return rows.filter((row) => {
    const card = String(row.card || "").trim();
    if (!card) return false;
    if (cards && (!cards.size || !cards.has(card))) return false;
    if (Number(row.amount) <= 0) return false;
    if (dateRange && !dateRange.containsIso(row.transaction_date)) return false;
    return true;
  });
}
