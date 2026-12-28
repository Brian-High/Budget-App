/** One palette for every chart in the app.
 *
 * Values are deliberately desaturated so charts sit inside the dark theme
 * instead of shouting. Hues still carry the old semantic associations
 * (Groceries green, Restaurant orange, Gas red …), and each category's
 * lightness is spread so neighbouring hues stay distinguishable.
 *
 * Constraint the values were checked against:
 *   - every colour has >= 4.5:1 contrast against the panel background
 *   - every pair of category colours differs by CIE76 ΔE >= 9
 *
 * styles.css mirrors the chrome colours (grid/axis/text/accent) as CSS custom
 * properties so the CSS-driven parts of the charts use the same values; the
 * test suite asserts the two copies stay identical.
 */

export const CATEGORY_COLORS = {
  Groceries: "#72ac85",
  Restaurant: "#b39782",
  Gas: "#ac7472",
  Merchandise: "#819cbc",
  Amazon: "#b09d75",
  "Home improvement": "#a37e6c",
  Outdoor: "#85ac72",
  Entertainment: "#917aac",
  Travel: "#669fa8",
  Auto: "#6f83a7",
  Subscriptions: "#ac728f",
  Services: "#afb389",
  Health: "#83acc1",
  Insurance: "#c3aaa2",
  Education: "#9b9764",
  "Fees & interest": "#a0adbb",
  Other: "#7c92a2",
  Uncategorized: "#ac72a0",
};

export const CARD_COLORS = {
  Amex: "#819cbc",
  Discover: "#b39782",
  Journey: "#72ac85",
  Quicksilver: "#917aac",
  Venmo: "#669fa8",
  "Venmo paybacks": "#85ac95",
};

/** Fallbacks for categories/cards the named map does not cover. */
export const SERIES_COLORS = [
  "#8fa6b8",
  "#93a883",
  "#b0a07a",
  "#a88383",
  "#948aa8",
  "#7ba09b",
  "#a89a86",
];

/** Overlay lines on the card chart. */
export const AVG_COLOR = "#c8cdd4";
export const MA_COLOR = "#d3b98c";

/** The single-series highlight (selected month, analyzer bars, active segment). */
export const SERIES_ACCENT = "#7fada8";

/** Chart chrome: grid, axis, tick text, and label ink. */
export const CHART_CHROME = {
  grid: "rgba(231, 236, 243, 0.07)",
  axis: "rgba(231, 236, 243, 0.13)",
  tick: "#9aa6b2",
  label: "#e7ecf3",
  labelInk: "#ffffff",
};

/** Neutral used for the collapsed "Other" bucket when it is not a real category. */
export const OTHER_COLOR = "#7c92a2";

/** Colour for a category, falling back through the series ramp. */
export function categoryColor(category, index = 0) {
  if (CATEGORY_COLORS[category]) return CATEGORY_COLORS[category];
  return SERIES_COLORS[index % SERIES_COLORS.length];
}

/** Colour for a card, falling back through the series ramp. */
export function cardColor(card, index = 0) {
  if (CARD_COLORS[card]) return CARD_COLORS[card];
  return SERIES_COLORS[index % SERIES_COLORS.length];
}

/** CSS custom properties the stylesheet mirrors, applied at boot. */
export const CSS_PALETTE_VARS = {
  "--chart-accent": SERIES_ACCENT,
  "--chart-avg": AVG_COLOR,
  "--chart-ma": MA_COLOR,
  "--chart-grid": CHART_CHROME.grid,
  "--chart-axis": CHART_CHROME.axis,
  "--chart-tick": CHART_CHROME.tick,
  "--chart-label": CHART_CHROME.label,
};

/** Push the palette into CSS custom properties so CSS and SVG cannot drift. */
export function applyPaletteToCss(root = globalThis.document?.documentElement) {
  if (!root) return;
  for (const [name, value] of Object.entries(CSS_PALETTE_VARS)) {
    root.style.setProperty(name, value);
  }
}
