/** One ordering rule for every horizontal bar chart: largest value on top.
 *
 * Bars are ranked by value descending, with a stable name tie-break so equal
 * values do not jump between renders. Charts must render this order top to
 * bottom without a CSS or axis reversal.
 */

export function barValue(bar, key = "amount") {
  const value = Number(bar?.[key]);
  return Number.isFinite(value) ? value : 0;
}

export function barName(bar) {
  return String(bar?.category ?? bar?.name ?? bar?.label ?? "");
}

export function compareBarsDescending(a, b, key = "amount") {
  const delta = barValue(b, key) - barValue(a, key);
  if (delta) return delta;
  return barName(a).localeCompare(barName(b));
}

/** Return a new array ranked largest → smallest. */
export function sortBarsDescending(bars, key = "amount") {
  return [...(bars || [])].sort((a, b) => compareBarsDescending(a, b, key));
}

/** True when every bar is at least as large as the one below it. */
export function isDescending(bars, key = "amount") {
  const list = bars || [];
  for (let i = 1; i < list.length; i += 1) {
    if (barValue(list[i], key) > barValue(list[i - 1], key) + 1e-9) return false;
  }
  return true;
}

/** Names of the bars, top to bottom, for assertions and tests. */
export function barOrder(bars) {
  return (bars || []).map(barName);
}
