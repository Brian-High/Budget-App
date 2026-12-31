/** Shared layout helpers for full-width budget charts. */

export function moneyLabel(n, { suffix = "" } = {}) {
  const value = Number(n) || 0;
  const abs = Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 0 });
  // A negative reads "−$500", never "$-500".
  return `${value < 0 ? "−" : ""}$${abs}${suffix}`;
}

export function compactMoney(n) {
  const value = Number(n) || 0;
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs >= 1000) {
    const thousands = abs / 1000;
    const rounded = Math.round(thousands * 10) / 10;
    const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return `${sign}$${text}k`;
  }
  return `${sign}$${Math.round(abs)}`;
}

export function horizontalBarRange(maxAmount) {
  return [0, Math.max(Number(maxAmount) || 0, 1) * 1.03];
}

export function amountAxisTicks(categories, amounts, { suffix = "" } = {}) {
  return {
    tickmode: "array",
    tickvals: categories,
    ticktext: amounts.map((amount) => moneyLabel(amount, { suffix })),
    automargin: true,
    ticks: "",
    showgrid: false,
    zeroline: false,
    tickfont: { size: 11 },
  };
}

export function estimateLabelWidth(text, fontSize = 12) {
  return String(text).length * fontSize * 0.58 + 8;
}

export function placeCategoryLabel(
  category,
  amount,
  xMax,
  plotWidth,
  { fontSize = 12, xref = "x", yref = "y" } = {},
) {
  const axisMax = Math.max(Number(xMax) || 0, 1);
  const width = Math.max(Number(plotWidth) || 0, 80);
  const value = Number(amount) || 0;
  const barPx = (value / axisMax) * width;
  const labelPx = estimateLabelWidth(category, fontSize);
  const gap = 8;
  const fitsOutside = barPx + gap + labelPx <= width - 2;
  const fitsInside = barPx >= labelPx + 14;

  if (fitsOutside) {
    return {
      name: "category-label",
      xref,
      yref,
      x: value,
      y: category,
      text: category,
      showarrow: false,
      xanchor: "left",
      yanchor: "middle",
      xshift: gap,
      font: { size: fontSize, color: "#e7ecf3" },
      captureevents: false,
    };
  }

  if (fitsInside) {
    return {
      name: "category-label",
      xref,
      yref,
      x: value,
      y: category,
      text: category,
      showarrow: false,
      xanchor: "right",
      yanchor: "middle",
      xshift: -8,
      font: { size: fontSize, color: "#ffffff" },
      bgcolor: "rgba(12, 15, 20, 0.62)",
      borderpad: 3,
      captureevents: false,
    };
  }

  return {
    name: "category-label",
    xref,
    yref,
    x: axisMax,
    y: category,
    text: category,
    showarrow: false,
    xanchor: "right",
    yanchor: "middle",
    xshift: -4,
    font: { size: fontSize, color: "#e7ecf3" },
    bgcolor: "rgba(12, 15, 20, 0.72)",
    borderpad: 3,
    captureevents: false,
  };
}

export function categoryLabelAnnotations(
  categories,
  amounts,
  { xMax, plotWidth = 640, fontSize = 12, xref = "x", yref = "y" } = {},
) {
  const axisMax = xMax || horizontalBarRange(Math.max(...amounts, 0))[1];
  return categories.map((category, index) =>
    placeCategoryLabel(category, amounts[index], axisMax, plotWidth, { fontSize, xref, yref }),
  );
}

export function isCategoryLabel(annotation) {
  return annotation?.name === "category-label";
}

export function refineCategoryLabels(layout, traces, containerWidth) {
  const bar = traces.find((trace) => trace.orientation === "h" && Array.isArray(trace.y));
  if (!bar) return layout;
  const margin = layout.margin || {};
  const plotWidth = Math.max(120, (containerWidth || 640) - (margin.l || 0) - (margin.r || 0));
  const fontSize = (containerWidth || 640) < 500 ? 11 : 12;
  const xMax = layout.xaxis?.range?.[1] || horizontalBarRange(Math.max(...bar.x, 0))[1];
  const others = (layout.annotations || []).filter((annotation) => !isCategoryLabel(annotation));
  layout.annotations = others.concat(
    categoryLabelAnnotations(bar.y, bar.x, { xMax, plotWidth, fontSize }),
  );
  if (layout.yaxis) {
    layout.yaxis = {
      ...layout.yaxis,
      tickfont: { ...(layout.yaxis.tickfont || {}), size: fontSize },
    };
  }
  return layout;
}

export function compactTickSpec(maxValue) {
  const max = Math.max(Number(maxValue) || 0, 1);
  const raw = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const residual = raw / magnitude;
  const nice = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10;
  const step = nice * magnitude;
  const tickvals = [];
  for (let value = 0; value <= max + 1e-9; value += step) {
    tickvals.push(Number(value.toFixed(6)));
  }
  if (!tickvals.length) tickvals.push(0);
  return {
    tickmode: "array",
    tickvals,
    ticktext: tickvals.map(compactMoney),
    tickprefix: "",
    separatethousands: false,
  };
}

export function maxTraceValue(traces, { axis = "y" } = {}) {
  let max = 0;
  for (const trace of traces) {
    const values = axis === "x" ? trace.x : trace.y;
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      const n = Number(value);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
}
