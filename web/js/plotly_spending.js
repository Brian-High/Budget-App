/** Interactive Plotly monthly-by-card chart. Mirrors plotly_spending.py. */

import {
  AVG_COLOR,
  MA_COLOR,
  cardColor,
  monthLabel,
  monthlyTotals,
  movingAverage,
} from "./plot_spending.js";

const GRID = "rgba(255, 255, 255, 0.08)";
const AXIS_LINE = "rgba(255, 255, 255, 0.14)";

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

export function plotMonthlyPlotly(months, cardNames, data, { window = 3, title = null, barmode = "group" } = {}) {
  const totals = monthlyTotals(months, cardNames, data);
  const avg = totals.length ? totals.reduce((a, b) => a + b, 0) / totals.length : 0;
  const ma = movingAverage(totals, window);
  const xLabels = months.map(monthLabel);
  const monthTotals = Object.fromEntries(months.map((m, i) => [m, totals[i]]));
  const stacked = barmode === "stack";

  if (title == null && months.length) {
    title = `Monthly spending by card (${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])})`;
  } else if (title == null) {
    title = "Monthly spending by card";
  }

  const traces = [];
  cardNames.forEach((card, i) => {
    const values = months.map((m) => data[m]?.[card] || 0);
    const pcts = months.map((m, idx) => {
      const mt = monthTotals[m];
      const denom = mt ? Math.abs(mt) : 0;
      return denom ? (100 * values[idx]) / denom : 0;
    });
    traces.push({
      name: card,
      type: "bar",
      x: xLabels,
      y: values,
      customdata: months.map((m, idx) => [m, pcts[idx]]),
      marker: { color: cardColor(card, i) },
      hovertemplate:
        `<b>%{x}</b><br>${card}: $%{y:,.2f}<br>%{customdata[1]:.1f}% of month net<extra></extra>`,
    });
  });

  const maX = [];
  const maY = [];
  ma.forEach((v, i) => {
    if (v != null) {
      maX.push(xLabels[i]);
      maY.push(v);
    }
  });
  if (maX.length) {
    traces.push({
      name: `${window}-mo moving avg (total)`,
      type: "scatter",
      mode: "lines+markers",
      x: maX,
      y: maY,
      line: { color: MA_COLOR, width: 2.5 },
      marker: { size: 7, color: MA_COLOR },
      hovertemplate: `<b>%{x}</b><br>${window}-mo MA: $%{y:,.2f}<extra></extra>`,
    });
  }

  traces.push({
    name: `Avg month net $${avg.toLocaleString("en-US", { maximumFractionDigits: 0 })}`,
    type: "scatter",
    mode: "lines",
    x: xLabels.length ? [xLabels[0], xLabels[xLabels.length - 1]] : [],
    y: [avg, avg],
    line: { color: AVG_COLOR, width: 2, dash: "dot" },
    hovertemplate: `<b>Average</b><br>$${avg.toLocaleString("en-US", { maximumFractionDigits: 2 })}<extra></extra>`,
  });

  const shapes = [];
  const hasNeg =
    totals.some((v) => v < 0) ||
    months.some((m) => cardNames.some((c) => (data[m]?.[c] || 0) < 0));
  if (hasNeg) {
    shapes.push({
      type: "line",
      xref: "paper",
      x0: 0,
      x1: 1,
      y0: 0,
      y1: 0,
      line: { color: GRID, width: 1 },
    });
  }

  const totalSpend = totals.reduce((a, b) => a + b, 0);
  const yMax = Math.max(avg, ...totals, ...maY, 0);
  const layout = {
    title: { text: title, x: 0.01, xanchor: "left", y: 0.98, yanchor: "top" },
    barmode: stacked ? "stack" : "group",
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { color: "#e7ecf3" },
    hovermode: "closest",
    legend: {
      orientation: "h",
      yanchor: "bottom",
      y: 1.06,
      x: 0,
      font: { size: 12 },
      traceorder: "normal",
      bgcolor: "rgba(0,0,0,0)",
    },
    yaxis: axis({
      title: "Spending ($)",
      tickprefix: "$",
      separatethousands: true,
      automargin: true,
      range: [hasNeg ? undefined : 0, yMax * 1.18 || 1],
    }),
    xaxis: axis({ title: "Month", tickangle: -30, automargin: true }),
    margin: { l: 52, r: 12, t: 118, b: 90 },
    height: 560,
    bargap: stacked ? 0.22 : 0.15,
    shapes,
    annotations: [
      {
        text:
          `Net total: $${totalSpend.toLocaleString("en-US", { maximumFractionDigits: 0 })} · ` +
          `Avg month net: $${avg.toLocaleString("en-US", { maximumFractionDigits: 0 })} · ` +
          `Months: ${months.length}`,
        xref: "paper",
        yref: "paper",
        x: 1,
        y: -0.2,
        showarrow: false,
        font: { size: 11, color: "#64748b" },
        xanchor: "right",
      },
    ],
  };
  return { traces, layout };
}
