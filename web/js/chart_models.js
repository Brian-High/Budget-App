/** Chart data models built from existing aggregation helpers. No rendering library. */

import { sortBarsDescending } from "./bar_order.js";
import { OTHER_COLOR } from "./palette.js";
import {
  GROUP_COLORS,
  categoriesRolledIntoOther,
  colorFor,
  foldRemainderIntoOther,
  monthLabel,
} from "./plot_categories.js";
import {
  AVG_COLOR,
  MA_COLOR,
  cardColor,
  monthLabel as cardMonthLabel,
  monthlyTotals,
  movingAverage,
} from "./plot_spending.js";

function categoryColors(plotCats) {
  const colors = Object.fromEntries(plotCats.map((cat, index) => [cat, colorFor(cat, index)]));
  if ("Other" in colors && !("Other" in GROUP_COLORS)) colors.Other = OTHER_COLOR;
  return colors;
}

function rangeTitle(months, fallback, custom, labelFn) {
  if (custom) return custom;
  if (months.length) return `${fallback} (${labelFn(months[0])} – ${labelFn(months[months.length - 1])})`;
  return fallback;
}

export function buildCategoryChartModel(
  categories,
  totals,
  months,
  monthly,
  { topN = 8, title = null, always } = {},
) {
  const [named, remainder, otherDetail] = categoriesRolledIntoOther(categories, totals, topN, always);
  const [plotCats, barTotals, monthlyPlot, usedOther] = foldRemainderIntoOther(
    named,
    remainder,
    totals,
    monthly,
    months,
  );
  const colors = categoryColors(plotCats);
  const bars = sortBarsDescending(
    Object.keys(barTotals).map((category) => ({
      category,
      amount: barTotals[category] || 0,
      color: colors[category] || OTHER_COLOR,
    })),
  );
  const monthTotals = Object.fromEntries(
    months.map((month) => [month, plotCats.reduce((sum, cat) => sum + (monthlyPlot[month][cat] || 0), 0)]),
  );
  const series = plotCats.map((category, index) => ({
    name: category,
    color: colors[category] || OTHER_COLOR,
    values: months.map((month) => monthlyPlot[month][category] || 0),
    legendrank: index + 1,
  }));
  const grand = Object.values(totals).reduce((sum, value) => sum + value, 0);
  return {
    kind: "category",
    title: rangeTitle(months, "Spending by category", title, monthLabel),
    totalsTitle: "Total spend by category",
    monthlyTitle: usedOther
      ? `Monthly spend by category (top ${Math.min(topN, named.length)} + Other)`
      : "Monthly spend by category",
    named,
    remainder,
    otherDetail,
    plotCats,
    barTotals,
    monthlyPlot,
    usedOther,
    colors,
    bars,
    months,
    monthLabels: months.map(monthLabel),
    monthTotals,
    series,
    grand,
    footnote: `Total: $${Math.round(grand).toLocaleString("en-US")} · Categories: ${categories.length} · Months: ${months.length}`,
  };
}

export function buildAveragesChartModel(
  categories,
  totals,
  months,
  monthly,
  { topN = 8, title = null, always } = {},
) {
  const nMonths = Math.max(months.length, 1);
  const averages = Object.fromEntries(categories.map((cat) => [cat, (totals[cat] || 0) / nMonths]));
  const [named, remainder, otherDetail] = categoriesRolledIntoOther(categories, averages, topN, always);
  const [plotCats, barAvgs, monthlyPlot] = foldRemainderIntoOther(
    named,
    remainder,
    averages,
    monthly,
    months,
  );
  const [, barPeriodTotals] = foldRemainderIntoOther(named, remainder, totals, monthly, months);
  const colors = categoryColors(plotCats);
  const bars = sortBarsDescending(
    Object.keys(barAvgs).map((category) => ({
      category,
      amount: barAvgs[category] || 0,
      periodTotal: barPeriodTotals[category] || 0,
      color: colors[category] || OTHER_COLOR,
    })),
  );
  const series = plotCats.map((category, index) => ({
    name: category,
    color: colors[category] || OTHER_COLOR,
    values: months.map((month) => monthlyPlot[month][category] || 0),
    average: barAvgs[category] || 0,
    legendrank: index + 1,
  }));
  const grand = Object.values(totals).reduce((sum, value) => sum + value, 0);
  const grandAvg = grand / nMonths;
  return {
    kind: "averages",
    title: rangeTitle(months, "Average monthly spend by category", title, monthLabel),
    totalsTitle: `Average per month (÷ ${nMonths} months)`,
    monthlyTitle: "Monthly spend by category (top series)",
    named,
    remainder,
    otherDetail,
    plotCats,
    barAvgs,
    barPeriodTotals,
    monthlyPlot,
    colors,
    bars,
    months,
    monthLabels: months.map(monthLabel),
    series,
    nMonths,
    grand,
    grandAvg,
    footnote: `Overall avg / month: $${Math.round(grandAvg).toLocaleString("en-US")} · Months: ${nMonths} · Categories: ${categories.length}`,
  };
}

export function buildCardChartModel(
  months,
  cardNames,
  data,
  { window = 3, title = null, barmode = "group" } = {},
) {
  const totals = monthlyTotals(months, cardNames, data);
  const avg = totals.length ? totals.reduce((sum, value) => sum + value, 0) / totals.length : 0;
  const ma = movingAverage(totals, window);
  const series = cardNames.map((card, index) => ({
    name: card,
    color: cardColor(card, index),
    values: months.map((month) => data[month]?.[card] || 0),
  }));
  const totalSpend = totals.reduce((sum, value) => sum + value, 0);
  const hasNeg =
    totals.some((value) => value < 0) ||
    months.some((month) => cardNames.some((card) => (data[month]?.[card] || 0) < 0));
  return {
    kind: "card",
    title: rangeTitle(months, "Monthly spending by card", title, cardMonthLabel),
    months,
    monthLabels: months.map(cardMonthLabel),
    cardNames,
    data,
    series,
    totals,
    avg,
    ma,
    window,
    barmode: barmode === "stack" ? "stack" : "group",
    avgColor: AVG_COLOR,
    maColor: MA_COLOR,
    hasNeg,
    totalSpend,
    footnote:
      `Net total: $${totalSpend.toLocaleString("en-US", { maximumFractionDigits: 0 })} · ` +
      `Avg month net: $${avg.toLocaleString("en-US", { maximumFractionDigits: 0 })} · ` +
      `Months: ${months.length}`,
  };
}
