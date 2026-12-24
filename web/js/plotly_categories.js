/** Interactive Plotly category charts. Mirrors plotly_categories.py. */

import {
  amountAxisTicks,
  categoryLabelAnnotations,
  horizontalBarRange,
  moneyLabel,
} from "./chart_layout.js";
import {
  GROUP_COLORS,
  categoriesRolledIntoOther,
  colorFor,
  foldRemainderIntoOther,
  monthLabel,
} from "./plot_categories.js";

const GRID = "rgba(255, 255, 255, 0.08)";
const AXIS_LINE = "rgba(255, 255, 255, 0.14)";

const DARK = {
  paper_bgcolor: "rgba(0,0,0,0)",
  plot_bgcolor: "rgba(0,0,0,0)",
  font: { color: "#e7ecf3" },
  hovermode: "closest",
};

function money(n) {
  return moneyLabel(n);
}

function axis(extra = {}) {
  return {
    gridcolor: GRID,
    zerolinecolor: GRID,
    gridwidth: 1,
    zerolinewidth: 1,
    linecolor: AXIS_LINE,
    tickcolor: AXIS_LINE,
    automargin: true,
    ...extra,
  };
}

function categoryLegend() {
  return {
    orientation: "h",
    yanchor: "bottom",
    y: 1.01,
    x: 0,
    font: { size: 12 },
    traceorder: "normal",
    tracegroupgap: 10,
    itemsizing: "constant",
    bgcolor: "rgba(0,0,0,0)",
  };
}

export function plotCategoriesPlotly(
  categories,
  totals,
  months,
  monthly,
  { topN = 8, title = null, always } = {},
) {
  const [top, remainder] = categoriesRolledIntoOther(categories, totals, topN, always);
  const [plotCats, barTotals, monthlyPlot, usedOther] = foldRemainderIntoOther(
    top,
    remainder,
    totals,
    monthly,
    months,
  );
  const colors = Object.fromEntries(plotCats.map((c, i) => [c, colorFor(c, i)]));
  if ("Other" in colors && !GROUP_COLORS.Other) colors.Other = "#c7c7c7";
  if ("Other" in colors && !( "Other" in GROUP_COLORS)) colors.Other = "#c7c7c7";

  const barCats = Object.keys(barTotals).sort((a, b) => barTotals[a] - barTotals[b]);
  const amounts = barCats.map((c) => barTotals[c]);
  const xLabels = months.map(monthLabel);
  const monthTotals = Object.fromEntries(
    months.map((m) => [m, plotCats.reduce((sum, c) => sum + (monthlyPlot[m][c] || 0), 0)]),
  );

  if (title == null && months.length) {
    title = `Spending by category (${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])})`;
  } else if (title == null) {
    title = "Spending by category";
  }
  const stackTitle = usedOther
    ? `Monthly spend by category (top ${Math.min(topN, top.length)} + Other)`
    : "Monthly spend by category";

  const traces = [
    {
      name: "Total",
      type: "bar",
      orientation: "h",
      y: barCats,
      x: amounts,
      marker: { color: barCats.map((c) => colors[c] || "#999") },
      hovertemplate: "<b>%{y}</b><br>Total: $%{x:,.2f}<extra></extra>",
      showlegend: false,
      cliponaxis: false,
      xaxis: "x",
      yaxis: "y",
    },
  ];

  plotCats.forEach((cat, index) => {
    const vals = months.map((m) => monthlyPlot[m][cat] || 0);
    const pcts = months.map((m, i) => {
      const mt = monthTotals[m];
      return mt ? (100 * vals[i]) / mt : 0;
    });
    traces.push({
      name: cat,
      type: "bar",
      x: xLabels,
      y: vals,
      customdata: months.map((m, i) => [m, pcts[i]]),
      marker: { color: colors[cat] || "#999" },
      hovertemplate:
        `<b>%{x}</b><br>${cat}: $%{y:,.2f}<br>%{customdata[1]:.1f}% of month<extra></extra>`,
      xaxis: "x2",
      yaxis: "y2",
      legendrank: index + 1,
    });
  });

  const grand = Object.values(totals).reduce((a, b) => a + b, 0);
  const maxAmount = Math.max(...amounts, 0);
  const xRange = horizontalBarRange(maxAmount);
  const layout = {
    ...DARK,
    title: { text: title, x: 0.01, xanchor: "left", y: 0.98, yanchor: "top" },
    barmode: "stack",
    legend: categoryLegend(),
    height: 900,
    margin: { l: 64, r: 16, t: 128, b: 88 },
    grid: { rows: 2, columns: 1, pattern: "independent" },
    xaxis: axis({
      title: "Total spending ($)",
      tickprefix: "$",
      domain: [0, 1],
      anchor: "y",
      range: xRange,
    }),
    yaxis: axis({
      title: "",
      domain: [0.62, 0.90],
      anchor: "x",
      ...amountAxisTicks(barCats, amounts),
    }),
    xaxis2: axis({ title: "Month", tickangle: -30, domain: [0, 1], anchor: "y2" }),
    yaxis2: axis({
      title: "Spending ($)",
      tickprefix: "$",
      separatethousands: true,
      automargin: true,
      domain: [0, 0.40],
      anchor: "x2",
    }),
    annotations: [
      { text: "Total spend by category", xref: "paper", yref: "paper", x: 0, y: 0.955, showarrow: false, xanchor: "left", yanchor: "bottom", font: { size: 13 } },
      { text: stackTitle, xref: "paper", yref: "paper", x: 0, y: 0.455, showarrow: false, xanchor: "left", yanchor: "bottom", font: { size: 13 } },
      ...categoryLabelAnnotations(barCats, amounts, { xMax: xRange[1] }),
      {
        text: `Total: ${money(grand)} · Categories: ${categories.length} · Months: ${months.length}`,
        xref: "paper",
        yref: "paper",
        x: 1,
        y: -0.12,
        showarrow: false,
        font: { size: 11, color: "#64748b" },
        xanchor: "right",
      },
    ],
  };
  return { traces, layout };
}

export function plotCategoryAveragesPlotly(
  categories,
  totals,
  months,
  monthly,
  { topN = 8, title = null, always } = {},
) {
  const nMonths = Math.max(months.length, 1);
  const averages = Object.fromEntries(categories.map((c) => [c, (totals[c] || 0) / nMonths]));
  const [top, remainder] = categoriesRolledIntoOther(categories, averages, topN, always);
  const [plotCats, barAvgs, monthlyPlot] = foldRemainderIntoOther(
    top,
    remainder,
    averages,
    monthly,
    months,
  );
  const [, barPeriodTotals] = foldRemainderIntoOther(top, remainder, totals, monthly, months);
  const colors = Object.fromEntries(plotCats.map((c, i) => [c, colorFor(c, i)]));
  if ("Other" in colors && !("Other" in GROUP_COLORS)) colors.Other = "#c7c7c7";

  const barCats = Object.keys(barAvgs).sort((a, b) => barAvgs[a] - barAvgs[b]);
  const avgVals = barCats.map((c) => barAvgs[c]);
  const xLabels = months.map(monthLabel);

  if (title == null && months.length) {
    title = `Average monthly spend by category (${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])})`;
  } else if (title == null) {
    title = "Average monthly spend by category";
  }

  const traces = [
    {
      name: "Monthly avg",
      type: "bar",
      orientation: "h",
      y: barCats,
      x: avgVals,
      customdata: barCats.map((c) => barPeriodTotals[c] || 0),
      marker: { color: barCats.map((c) => colors[c] || "#999") },
      hovertemplate:
        `<b>%{y}</b><br>Avg / month: $%{x:,.2f}<br>Period total: $%{customdata:,.2f}<br>Months: ${nMonths}<extra></extra>`,
      showlegend: false,
      cliponaxis: false,
      xaxis: "x",
      yaxis: "y",
    },
  ];

  plotCats.forEach((cat, index) => {
    const vals = months.map((m) => monthlyPlot[m][cat] || 0);
    const avg = barAvgs[cat] || 0;
    traces.push({
      name: cat,
      type: "scatter",
      mode: "lines+markers",
      x: xLabels,
      y: vals,
      line: { color: colors[cat] || "#999", width: 2 },
      marker: { size: 6 },
      customdata: vals.map(() => avg),
      hovertemplate:
        `<b>%{x}</b><br>${cat}: $%{y:,.2f}<br>Category avg: $%{customdata:,.2f}/mo<extra></extra>`,
      xaxis: "x2",
      yaxis: "y2",
      legendrank: index + 1,
    });
  });

  const grandAvg = Object.values(totals).reduce((a, b) => a + b, 0) / nMonths;
  const maxAvg = Math.max(...avgVals, 0);
  const xRange = horizontalBarRange(maxAvg);
  const layout = {
    ...DARK,
    title: { text: title, x: 0.01, xanchor: "left", y: 0.98, yanchor: "top" },
    legend: categoryLegend(),
    height: 900,
    margin: { l: 72, r: 16, t: 128, b: 88 },
    xaxis: axis({
      title: "Average monthly spending ($)",
      tickprefix: "$",
      domain: [0, 1],
      anchor: "y",
      range: xRange,
    }),
    yaxis: axis({
      title: "",
      domain: [0.62, 0.90],
      anchor: "x",
      ...amountAxisTicks(barCats, avgVals, { suffix: "/mo" }),
    }),
    xaxis2: axis({ title: "Month", tickangle: -30, domain: [0, 1], anchor: "y2" }),
    yaxis2: axis({
      title: "Spending that month ($)",
      tickprefix: "$",
      separatethousands: true,
      automargin: true,
      domain: [0, 0.40],
      anchor: "x2",
    }),
    annotations: [
      {
        text: `Average per month (÷ ${nMonths} months)`,
        xref: "paper",
        yref: "paper",
        x: 0,
        y: 0.955,
        showarrow: false,
        xanchor: "left",
        yanchor: "bottom",
        font: { size: 13 },
      },
      {
        text: "Monthly spend by category (top series)",
        xref: "paper",
        yref: "paper",
        x: 0,
        y: 0.455,
        showarrow: false,
        xanchor: "left",
        yanchor: "bottom",
        font: { size: 13 },
      },
      ...categoryLabelAnnotations(barCats, avgVals, { xMax: xRange[1] }),
      {
        text: `Overall avg / month: ${money(grandAvg)} · Months: ${nMonths} · Categories: ${categories.length}`,
        xref: "paper",
        yref: "paper",
        x: 1,
        y: -0.12,
        showarrow: false,
        font: { size: 11, color: "#64748b" },
        xanchor: "right",
      },
    ],
  };
  return { traces, layout };
}
