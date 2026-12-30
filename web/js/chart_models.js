/** Chart data models built from existing aggregation helpers. No rendering library. */

import { sortBarsDescending } from "./bar_order.js";
import { OTHER_COLOR } from "./palette.js";
import {
  GROUP_COLORS,
  ONE_OFFS,
  categoriesRolledIntoOther,
  colorForCategory,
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
import { averageMonthlySpend, shortMonth } from "./spend_analyzer.js";

function categoryColors(plotCats, decisions = null) {
  const colors = Object.fromEntries(
    plotCats.map((cat, index) => [cat, colorForCategory(decisions, cat, index)]),
  );
  if ("Other" in colors && !("Other" in GROUP_COLORS)) colors.Other = OTHER_COLOR;
  return colors;
}

export function buildCategoryChartModel(
  categories,
  totals,
  months,
  monthly,
  { topN = 8, always, decisions = null } = {},
) {
  const [named, remainder, otherDetail] = categoriesRolledIntoOther(categories, totals, topN, always);
  const [plotCats, barTotals, monthlyPlot, usedOther] = foldRemainderIntoOther(
    named,
    remainder,
    totals,
    monthly,
    months,
  );
  const colors = categoryColors(plotCats, decisions);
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
  };
}

/**
 * Averages per category, divided by the same full months the analyzer uses.
 *
 * The running current month is left out of the divisor, exactly like the Spend
 * analyzer's average line, so the two tabs quote one number for a typical
 * month instead of two that differ by the partial month.
 */
export function buildAveragesChartModel(
  categories,
  totals,
  months,
  monthly,
  { topN = 8, always, today = null, decisions = null } = {},
) {
  // The average is a typical month. A one-off purchase is quoted beside it
  // rather than divided into it, and the tab's per-category figures follow the
  // same rule so the two cannot disagree.
  const bars = months.map((month) => ({
    month,
    total: monthTotalsFor(monthly, month) - (monthly[month]?.[ONE_OFFS] || 0),
  }));
  const average = averageMonthlySpend(bars, { today });
  const nMonths = Math.max(average.count, 1);
  const oneOffsTotal = totals[ONE_OFFS] || 0;
  // A one-off gets no monthly average of its own — that is the whole point —
  // but it stays in the list with its period total, so it reads as "counted,
  // not averaged" rather than "$0, you have none".
  const averages = Object.fromEntries(
    categories
      .filter((cat) => cat !== ONE_OFFS)
      .map((cat) => [cat, (totals[cat] || 0) / nMonths]),
  );
  if (categories.includes(ONE_OFFS)) averages[ONE_OFFS] = 0;
  const [named, remainder, otherDetail] = categoriesRolledIntoOther(categories, averages, topN, always);
  const [plotCats, barAvgs, monthlyPlot] = foldRemainderIntoOther(
    named,
    remainder,
    averages,
    monthly,
    months,
  );
  const [, barPeriodTotals] = foldRemainderIntoOther(named, remainder, totals, monthly, months);
  const colors = categoryColors(plotCats, decisions);
  const sortedBars = sortBarsDescending(
    Object.keys(barAvgs).map((category) => ({
      category,
      amount: barAvgs[category] || 0,
      periodTotal: barPeriodTotals[category] || 0,
      color: colors[category] || OTHER_COLOR,
      // One-offs has no monthly average: it shows its period total instead, so
      // the row reads as "counted, not averaged" rather than "$0".
      ...(category === ONE_OFFS && barPeriodTotals[ONE_OFFS]
        ? {
            amount: barPeriodTotals[ONE_OFFS],
            suffix: "",
            label: "One-offs (total)",
          }
        : {}),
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
  // The typical-month figure leaves the one-offs out; the total beside it still
  // includes them, because they are real spending.
  const grandAvg = (grand - oneOffsTotal) / nMonths;
  return {
    kind: "averages",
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
    bars: sortedBars,
    months,
    monthLabels: months.map(monthLabel),
    series,
    nMonths,
    grand,
    grandAvg,
    average,
    averageNote: averageNoteFor(average),
    oneOffsTotal,
    hasOneOffs: Boolean(oneOffsTotal),
  };
}

/** The same one-line caveat the Spend analyzer shows for its average. */
function averageNoteFor(average) {
  if (!average?.count || !average.excluded.length) return "";
  const which = average.excluded.map(shortMonth).join(", ");
  return `* ${which} isn't over yet, so the average uses the ${average.count} full ${average.count === 1 ? "month" : "months"}.`;
}

function monthTotalsFor(monthly, month) {
  const bucket = monthly?.[month] || {};
  return Object.values(bucket).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

export function buildCardChartModel(
  months,
  cardNames,
  data,
  { window = 3, barmode = "group" } = {},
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
  };
}
