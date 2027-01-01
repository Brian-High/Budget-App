/** One palette for every chart in the app.
 *
 * Mid-saturation: deliberately between the original loud matplotlib hues and
 * the very muted first pass. Saturation stays inside 0.30-0.50, and within that
 * band the values were chosen to maximise the smallest pairwise CIE76 ΔE
 * between the 18 category colours, so adjacent stacked segments and
 * overlapping line series stay separable.
 *
 * Guarantees the test suite enforces:
 *   - every colour clears 4.5:1 contrast against the panel and page backgrounds
 *   - every pair of category colours differs by CIE76 ΔE >= 16
 *     (achieved worst pair: 16.5)
 *   - mean saturation sits in the 0.35-0.45 band (achieved: 0.40)
 *   - hues stay within 10 degrees of their semantic anchor
 *     (Groceries green, Restaurant orange, Gas red, …)
 *
 * styles.css mirrors the chrome colours as CSS custom properties so the
 * CSS-driven parts of the charts use the same values; a test asserts the two
 * copies stay identical.
 */

export const CATEGORY_COLORS = {
  Groceries: "#44975a",
  Restaurant: "#be895b",
  Gas: "#bd7f81",
  Merchandise: "#4a8aba",
  Amazon: "#d1be89",
  "Home improvement": "#caab9b",
  Outdoor: "#a6d194",
  Entertainment: "#a088c3",
  Travel: "#68c0ca",
  Auto: "#6282cb",
  Subscriptions: "#cc8fb3",
  Services: "#808849",
  Health: "#5e9ab0",
  Insurance: "#bf6d4f",
  Education: "#cecb73",
  "Fees & interest": "#8cadd9",
  Other: "#a1bece",
  Uncategorized: "#c45fb6",
  // A distinct violet, clear of Entertainment (#a088c3) and Uncategorized by
  // ΔE 18.9 and 19.1, and of every fallback ramp colour by 40.
  "One-offs": "#a675cd",
  // The categories a bank account brings that a card statement rarely does:
  // rent, a utility, money sent through Venmo or Zelle, a paper cheque, and a
  // card payment whose statement has not been uploaded. Each sits clear of the
  // colours above by at least ΔE 16, and of the fallback ramp by as much.
  Rent: "#cd6568",
  Utilities: "#4d8f7d",
  "Venmo & Zelle": "#d892d8",
  Checks: "#acd2c1",
  "Card payment (no statement)": "#75d178",
  // A deeper green than --good, and clear of Groceries (#44975a) by ΔE 20.7,
  // so a stack segment reads as its own thing rather than as groceries.
  Investing: "#4aa540",
};

export const CARD_COLORS = {
  Amex: "#628ccb",
  Discover: "#aa7d50",
  Journey: "#40bf6a",
  Quicksilver: "#a979d2",
  Venmo: "#64b5be",
  "Venmo paybacks": "#369671",
};

/** Fallbacks for categories/cards the named maps do not cover. */
export const SERIES_COLORS = [
  "#8cbf40",
  "#cb6285",
  "#71d0b4",
  "#b8973d",
  "#649031",
  "#40bf40",
  "#9aa136",
];

/** Overlay lines on the card chart: light neutrals, clear of every card hue. */
export const AVG_COLOR = "#c9cccf";
export const MA_COLOR = "#d7c6a7";

/** The single-series highlight (selected month, analyzer bars, active segment). */
export const SERIES_ACCENT = "#7bc1bb";

/**
 * "Statements are probably missing here" red for the coverage timeline.
 *
 * Deliberately a real red rather than the pale `--danger` ink, which is tuned
 * for text on a panel. It clears 4.5:1 on both the panel and the page, and its
 * smallest CIE76 distance to any card colour is 26, so a red run never reads as
 * just another card's hue.
 */
export const MISSING_COLOR = "#e0605f";

/** Chart chrome: grid, axis, tick text, and label ink. */
export const CHART_CHROME = {
  grid: "rgba(231, 236, 243, 0.08)",
  axis: "rgba(231, 236, 243, 0.14)",
  tick: "#9aa6b2",
  label: "#e7ecf3",
  labelInk: "#ffffff",
};

/** Neutral used for the collapsed "Other" bucket when it is not a real category. */
export const OTHER_COLOR = "#a1bece";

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
  "--chart-accent-soft": "rgba(123, 193, 187, 0.26)",
  "--chart-accent-hover": "rgba(123, 193, 187, 0.40)",
  "--chart-avg": AVG_COLOR,
  "--chart-ma": MA_COLOR,
  "--chart-grid": CHART_CHROME.grid,
  "--chart-axis": CHART_CHROME.axis,
  "--chart-tick": CHART_CHROME.tick,
  "--chart-label": CHART_CHROME.label,
  "--chart-missing": MISSING_COLOR,
  // The cash flow chart's Investing piece. One colour for the category and the
  // bar, so a segment and its legend entry cannot drift apart.
  "--chart-invested": CATEGORY_COLORS.Investing,
};

/** Push the palette into CSS custom properties so CSS and SVG cannot drift. */
export function applyPaletteToCss(root = globalThis.document?.documentElement) {
  if (!root) return;
  for (const [name, value] of Object.entries(CSS_PALETTE_VARS)) {
    root.style.setProperty(name, value);
  }
}
