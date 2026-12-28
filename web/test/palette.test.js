/** The chart palette lives in one place and stays readable on the dark theme. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { sortBarsDescending } from "../js/bar_order.js";
import {
  AVG_COLOR,
  CATEGORY_COLORS,
  CARD_COLORS,
  CHART_CHROME,
  CSS_PALETTE_VARS,
  MA_COLOR,
  OTHER_COLOR,
  SERIES_ACCENT,
  SERIES_COLORS,
  applyPaletteToCss,
  cardColor,
  categoryColor,
} from "../js/palette.js";
import { buildCategoryChartModel } from "../js/chart_models.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  aggregate,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "../js/plot_categories.js";
import { loadMonthlyByCard } from "../js/plot_spending.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

const CSS = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const PANEL = "#161b22";
const BG = "#0c0f14";

/* ---------- colour maths ---------- */

function rgb(hex) {
  const value = hex.trim().replace("#", "");
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
}

function channel(c) {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const [r, g, b] = rgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function lab(hex) {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function deltaE(a, b) {
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

function saturation(hex) {
  const [r, g, b] = rgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return 0;
  return l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
}

function allPaletteColors() {
  return [
    ...Object.entries(CATEGORY_COLORS).map(([name, hex]) => [`category:${name}`, hex]),
    ...Object.entries(CARD_COLORS).map(([name, hex]) => [`card:${name}`, hex]),
    ...SERIES_COLORS.map((hex, index) => [`series:${index}`, hex]),
    ["accent", SERIES_ACCENT],
    ["avg", AVG_COLOR],
    ["ma", MA_COLOR],
    ["other", OTHER_COLOR],
  ];
}

/* ---------- the palette itself ---------- */

test("every chart colour is a valid hex", () => {
  for (const [name, hex] of allPaletteColors()) {
    assert.match(hex, /^#[0-9a-f]{6}$/i, `${name} is not a 6-digit hex: ${hex}`);
  }
});

test("every chart colour stays readable on the panel and page backgrounds", () => {
  for (const [name, hex] of allPaletteColors()) {
    assert.ok(contrast(hex, PANEL) >= 4.5, `${name} (${hex}) contrast on panel is ${contrast(hex, PANEL).toFixed(2)}`);
    assert.ok(contrast(hex, BG) >= 4.5, `${name} (${hex}) contrast on page is ${contrast(hex, BG).toFixed(2)}`);
  }
});

test("the palette is mid-saturated: calmer than the originals, livelier than the muted pass", () => {
  const sats = allPaletteColors().map(([, hex]) => saturation(hex));
  const mean = sats.reduce((a, b) => a + b, 0) / sats.length;
  assert.ok(mean >= 0.35 && mean <= 0.45, `mean saturation ${mean.toFixed(3)} outside 0.35-0.45`);
  for (const [name, hex] of allPaletteColors()) {
    assert.ok(saturation(hex) <= 0.52, `${name} (${hex}) saturation ${saturation(hex).toFixed(2)} is too loud`);
  }
});

test("category colours stay distinguishable from one another", () => {
  const names = Object.keys(CATEGORY_COLORS);
  let worst = Infinity;
  let worstPair = null;
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const distance = deltaE(CATEGORY_COLORS[names[i]], CATEGORY_COLORS[names[j]]);
      if (distance < worst) {
        worst = distance;
        worstPair = [names[i], names[j]];
      }
    }
  }
  // The palette was optimised for this: report the pair that actually binds.
  console.log(`worst category pair: ${worstPair[0]} vs ${worstPair[1]} ΔE ${worst.toFixed(2)}`);
  assert.ok(worst >= 16, `worst pair ${worstPair.join(" vs ")} only ΔE ${worst.toFixed(1)}`);
});

test("card colours stay distinguishable from one another", () => {
  const names = Object.keys(CARD_COLORS);
  let worst = Infinity;
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      worst = Math.min(worst, deltaE(CARD_COLORS[names[i]], CARD_COLORS[names[j]]));
    }
  }
  assert.ok(worst >= 16, `worst card pair only ΔE ${worst.toFixed(1)}`);
});

test("the selected-month accent is clearly separated from the unselected fill", () => {
  // Unselected bars are the accent at 24% over the panel; the selected bar is solid.
  const blended = (() => {
    const fg = rgb(SERIES_ACCENT);
    const bg = rgb(PANEL);
    const mix = fg.map((c, i) => Math.round(c * 0.24 + bg[i] * 0.76));
    return `#${mix.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  })();
  assert.ok(deltaE(SERIES_ACCENT, blended) >= 10, "selected month must stand out from the rest");
  assert.ok(contrast(SERIES_ACCENT, PANEL) >= 4.5);
});

test("categoryColor and cardColor prefer the named maps then the series ramp", () => {
  assert.equal(categoryColor("Groceries"), CATEGORY_COLORS.Groceries);
  assert.equal(categoryColor("Something new", 2), SERIES_COLORS[2]);
  assert.equal(cardColor("Amex"), CARD_COLORS.Amex);
  assert.equal(cardColor("Some card", 4), SERIES_COLORS[4]);
  assert.equal(categoryColor("Other"), CATEGORY_COLORS.Other);
});

test("the card chart's overlay lines stand apart from every card colour", () => {
  for (const [name, overlay] of [["avg", AVG_COLOR], ["ma", MA_COLOR]]) {
    for (const [card, hex] of Object.entries(CARD_COLORS)) {
      const distance = deltaE(overlay, hex);
      assert.ok(distance >= 20, `${name} (${overlay}) vs ${card} (${hex}) only ΔE ${distance.toFixed(1)}`);
    }
  }
});

test("the fallback ramp stays clear of the named category colours", () => {
  for (const hex of SERIES_COLORS) {
    for (const [name, cat] of Object.entries(CATEGORY_COLORS)) {
      assert.ok(deltaE(hex, cat) >= 16, `ramp ${hex} vs ${name} only ΔE ${deltaE(hex, cat).toFixed(1)}`);
    }
  }
});

test("semantic hues survive: Groceries green, Restaurant orange, Gas red", () => {
  const hueOf = (hex) => {
    const [r, g, b] = rgb(hex).map((c) => c / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max === min) return 0;
    let h;
    if (max === r) h = ((g - b) / (max - min)) % 6;
    else if (max === g) h = (b - r) / (max - min) + 2;
    else h = (r - g) / (max - min) + 4;
    return ((h * 60) % 360 + 360) % 360;
  };
  const near = (hex, target, tolerance = 25) => {
    const delta = Math.abs(((hueOf(hex) - target + 180) % 360) - 180);
    return delta <= tolerance;
  };
  assert.ok(near(CATEGORY_COLORS.Groceries, 140), `Groceries hue ${hueOf(CATEGORY_COLORS.Groceries).toFixed(0)}`);
  assert.ok(near(CATEGORY_COLORS.Restaurant, 26), `Restaurant hue ${hueOf(CATEGORY_COLORS.Restaurant).toFixed(0)}`);
  assert.ok(near(CATEGORY_COLORS.Gas, 2), `Gas hue ${hueOf(CATEGORY_COLORS.Gas).toFixed(0)}`);
  assert.ok(near(CATEGORY_COLORS.Merchandise, 212), `Merchandise hue ${hueOf(CATEGORY_COLORS.Merchandise).toFixed(0)}`);
  assert.ok(near(CATEGORY_COLORS.Travel, 188), `Travel hue ${hueOf(CATEGORY_COLORS.Travel).toFixed(0)}`);
});

test("chart chrome keeps tick text readable and grid lines subtle", () => {
  assert.ok(contrast(CHART_CHROME.tick, PANEL) >= 4.5);
  assert.ok(contrast(CHART_CHROME.label, PANEL) >= 4.5);
  const grid = CHART_CHROME.grid.match(/rgba?\(([^)]+)\)/)[1].split(",").map(Number);
  assert.ok(grid[3] <= 0.12, "grid lines should stay faint");
  const axis = CHART_CHROME.axis.match(/rgba?\(([^)]+)\)/)[1].split(",").map(Number);
  assert.ok(axis[3] <= 0.2, "axis lines should stay subtle");
});

/* ---------- one source of truth ---------- */

test("styles.css mirrors the palette module's CSS variables", () => {
  for (const [name, value] of Object.entries(CSS_PALETTE_VARS)) {
    const match = CSS.match(new RegExp(`${name}:\\s*([^;]+);`));
    assert.ok(match, `${name} is missing from styles.css`);
    assert.equal(match[1].trim(), value, `${name} drifted between palette.js and styles.css`);
  }
});

test("styles.css derives chart fills from palette variables, not hardcoded hex", () => {
  assert.match(CSS, /\.sa-month-bar\s*\{[^}]*background:\s*var\(--chart-accent-soft\)/);
  assert.match(CSS, /\.sa-month\.selected \.sa-month-bar\s*\{\s*background:\s*var\(--chart-accent\)/);
  assert.match(CSS, /\.sa-row-fill\s*\{[^}]*background:\s*var\(--chart-accent\)/);
  assert.match(CSS, /\.chart-seg\.active\s*\{\s*stroke:\s*var\(--chart-label\)/);
});

test("no chart module keeps its own category hex list", () => {
  const sources = [
    "plot_categories.js",
    "plot_spending.js",
    "chart_models.js",
    "svg_charts.js",
    "html_bars.js",
    "spend_analyzer_view.js",
  ].map((name) => [name, readFileSync(new URL(`../js/${name}`, import.meta.url), "utf8")]);
  for (const [name, source] of sources) {
    assert.ok(!/["']#[0-9a-f]{6}["']/i.test(source), `${name} still hardcodes a hex colour`);
  }
});

test("the palette can be pushed onto CSS custom properties", () => {
  const written = {};
  applyPaletteToCss({ style: { setProperty: (name, value) => { written[name] = value; } } });
  assert.deepEqual(written, CSS_PALETTE_VARS);
});

/* ---------- the charts actually use it ---------- */

function sampleRows() {
  return importStatementFiles(
    ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"].map((name) => [
      name,
      readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8"),
    ]),
  ).transactions;
}

test("category chart bars and series use the palette colours", () => {
  const loaded = dropEdgeCats(
    loadTransactions({ rows: sampleRows(), normalize: true, useMerchantRules: true, dropVenmoPaybacks: false }),
  );
  const [categories, totals, months, monthly] = aggregate(loaded, { always: CORE_CATEGORIES });
  const model = buildCategoryChartModel(categories, totals, months, monthly, { topN: 8, always: CORE_CATEGORIES });
  const palette = new Set(Object.values(CATEGORY_COLORS));
  for (const bar of model.bars) {
    assert.ok(palette.has(bar.color) || bar.color === OTHER_COLOR, `${bar.category} uses ${bar.color}`);
  }
  for (const entry of model.series) {
    assert.ok(palette.has(entry.color) || entry.color === OTHER_COLOR, `${entry.name} uses ${entry.color}`);
  }
});

test("card chart series use the card palette", () => {
  const rows = sampleRows();
  const [, cardNames, data] = loadMonthlyByCard({ rows, dropVenmoPaybacks: false });
  const months = Object.keys(data).sort();
  const series = cardNames.map((card, index) => ({ name: card, color: cardColor(card, index) }));
  const palette = new Set(Object.values(CARD_COLORS));
  for (const entry of series) {
    assert.ok(palette.has(entry.color), `${entry.name} uses ${entry.color}`);
  }
  assert.ok(months.length > 0);
  assert.ok(cardNames.length > 0);
});

test("bars and series keep a stable colour per category", () => {
  const loaded = dropEdgeCats(
    loadTransactions({ rows: sampleRows(), normalize: true, useMerchantRules: true, dropVenmoPaybacks: false }),
  );
  const [categories, totals, months, monthly] = aggregate(loaded, { always: CORE_CATEGORIES });
  const wide = buildCategoryChartModel(categories, totals, months, monthly, { topN: 99, always: CORE_CATEGORIES });
  const narrow = buildCategoryChartModel(categories, totals, months, monthly, { topN: 8, always: CORE_CATEGORIES });
  const wideColors = Object.fromEntries(wide.bars.map((bar) => [bar.category, bar.color]));
  for (const bar of narrow.bars) {
    if (bar.category === "Other") continue;
    assert.equal(bar.color, wideColors[bar.category], `${bar.category} changed colour with top-N`);
  }
});

test("the stacked series order is independent of the palette", () => {
  const sorted = sortBarsDescending([
    { category: "Gas", amount: 10, color: CATEGORY_COLORS.Gas },
    { category: "Groceries", amount: 90, color: CATEGORY_COLORS.Groceries },
  ]);
  assert.deepEqual(sorted.map((bar) => bar.category), ["Groceries", "Gas"]);
  assert.equal(sorted[1].color, CATEGORY_COLORS.Gas);
});
