/** Zero-dependency SVG stacked/grouped bars and line charts. */

import { sortBarsDescending } from "./bar_order.js";
import { compactMoney, compactTickSpec } from "./chart_layout.js";
import { AVG_COLOR, CHART_CHROME, MA_COLOR } from "./palette.js";
import { escapeHtml } from "./tx_list.js";

const GRID = CHART_CHROME.grid;
const AXIS = CHART_CHROME.axis;
const TEXT = CHART_CHROME.tick;
const LABEL = CHART_CHROME.label;

function svgEl(name, attrs = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    el.setAttribute(key, String(value));
  }
  return el;
}

function niceScale(maxValue, { minValue = 0 } = {}) {
  const max = Math.max(Number(maxValue) || 0, 1);
  const min = Math.min(Number(minValue) || 0, 0);
  const ticks = compactTickSpec(max * 1.08);
  let top = ticks.tickvals[ticks.tickvals.length - 1] || max;
  if (top < max) top = max * 1.08;
  return { min, max: top, ticks: ticks.tickvals.filter((value) => value <= top + 1e-9) };
}

function monthTickIndexes(count, width) {
  if (count <= 1) return [0];
  const budget = Math.max(3, Math.floor(width / (width < 420 ? 42 : 52)));
  if (count <= budget) return [...Array(count).keys()];
  const step = Math.ceil(count / budget);
  const indexes = [];
  for (let i = 0; i < count; i += step) indexes.push(i);
  if (indexes[indexes.length - 1] !== count - 1) {
    if (count - 1 - indexes[indexes.length - 1] < step) indexes[indexes.length - 1] = count - 1;
    else indexes.push(count - 1);
  }
  return indexes;
}

function conciseMonth(label, labels) {
  const years = new Set(labels.map((item) => String(item).split(" ")[1]).filter(Boolean));
  if (years.size === 1) return String(label).split(" ")[0];
  return label;
}

function chartBox(host, { height, left = 42, right = 10, top = 12, bottom = 34 } = {}) {
  const width = Math.max(host.clientWidth || host.parentElement?.clientWidth || 320, 240);
  return {
    width,
    height,
    left,
    right,
    top,
    bottom,
    plotW: Math.max(40, width - left - right),
    plotH: Math.max(40, height - top - bottom),
  };
}

function yPos(value, scale, box) {
  const span = scale.max - scale.min || 1;
  return box.top + ((scale.max - value) / span) * box.plotH;
}

function drawGrid(svg, box, scale) {
  for (const tick of scale.ticks) {
    const y = yPos(tick, scale, box);
    svg.appendChild(
      svgEl("line", {
        x1: box.left,
        x2: box.left + box.plotW,
        y1: y,
        y2: y,
        stroke: GRID,
        "stroke-width": 1,
      }),
    );
    const label = svgEl("text", {
      x: box.left - 6,
      y: y + 3,
      fill: TEXT,
      "font-size": 10,
      "text-anchor": "end",
    });
    label.textContent = compactMoney(tick);
    svg.appendChild(label);
  }
  svg.appendChild(
    svgEl("line", {
      x1: box.left,
      x2: box.left + box.plotW,
      y1: box.top + box.plotH,
      y2: box.top + box.plotH,
      stroke: AXIS,
      "stroke-width": 1,
    }),
  );
}

function drawMonthLabels(svg, box, labels, indexes) {
  indexes.forEach((index) => {
    const x = box.left + ((index + 0.5) / labels.length) * box.plotW;
    const text = svgEl("text", {
      x,
      y: box.height - 10,
      fill: TEXT,
      "font-size": 10,
      "text-anchor": "middle",
    });
    text.textContent = conciseMonth(labels[index], labels);
    svg.appendChild(text);
  });
}

function ensureTooltip(host) {
  let tip = host.querySelector(".chart-tooltip");
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "chart-tooltip hidden";
    host.appendChild(tip);
  }
  return tip;
}

function showTooltip(host, html, clientX, clientY) {
  const tip = ensureTooltip(host);
  tip.innerHTML = html;
  tip.classList.remove("hidden");
  const rect = host.getBoundingClientRect();
  const left = Math.min(Math.max(8, clientX - rect.left + 12), rect.width - tip.offsetWidth - 8);
  const top = Math.max(8, clientY - rect.top - tip.offsetHeight - 10);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function hideTooltip(host) {
  host.querySelector(".chart-tooltip")?.classList.add("hidden");
}

function visibleSeries(series, hidden) {
  const skip = hidden instanceof Set ? hidden : new Set(hidden || []);
  return series.filter((item) => !skip.has(item.name));
}

/**
 * Series order for one month's stack: that month's largest value at the
 * bottom, then descending upward. Zero/empty values sort last and render
 * nothing, so they never take a slot. Ties break by name for stability.
 */
export function stackedOrder(series, monthIndex) {
  const present = (series || []).filter((item) => Number(item.values[monthIndex]) || 0);
  return sortBarsDescending(
    present.map((item) => ({
      item,
      name: item.name,
      amount: Number(item.values[monthIndex]) || 0,
    })),
  ).map((entry) => entry.item);
}

/** Tallest month and deepest credit, so both fit on one scale. */
function stackedRange(series, monthCount) {
  let max = 0;
  let min = 0;
  for (let i = 0; i < monthCount; i += 1) {
    let up = 0;
    let down = 0;
    for (const item of series) {
      const value = Number(item.values[i]) || 0;
      if (value >= 0) up += value;
      else down += value;
    }
    if (up > max) max = up;
    if (down < min) min = down;
  }
  return { max, min };
}

function groupedMax(series) {
  let max = 0;
  for (const item of series) {
    for (const value of item.values) {
      if (Number(value) > max) max = Number(value);
    }
  }
  return max;
}

export function renderLegend(host, series, { hidden = [], highlight = null, line = false } = {}) {
  if (!host) return;
  const skip = new Set(hidden);
  host.innerHTML = series
    .map((item) => {
      const off = skip.has(item.name);
      const active = highlight === item.name;
      const swatch = line
        ? `<i class="legend-line" style="background:${escapeHtml(item.color)}"></i>`
        : `<i style="background:${escapeHtml(item.color)}"></i>`;
      return `<button type="button" class="legend-item${off ? " off" : ""}${active ? " active" : ""}" data-legend="${escapeHtml(item.name)}" aria-pressed="${active || !off ? "true" : "false"}">${swatch}${escapeHtml(item.name)}</button>`;
    })
    .join("");
}

export function renderBarChart(host, model, options = {}) {
  if (!host) return;
  const {
    hidden = [],
    highlight = null,
    selected = null,
    onSegmentClick = null,
    height = window.innerWidth < 768 ? 280 : 340,
  } = options;
  const series = visibleSeries(model.series, hidden);
  const stacked = model.barmode !== "group";
  const monthCount = model.months.length;
  const overlayMax = Math.max(model.avg || 0, ...(model.ma || []).filter((value) => value != null), 0);
  const range = stacked ? stackedRange(series, monthCount) : { max: groupedMax(series), min: 0 };
  const dataMax = range.max;
  const scale = niceScale(Math.max(dataMax, overlayMax, 1), {
    minValue: range.min < 0 || model.hasNeg ? range.min : 0,
  });
  const box = chartBox(host, { height });
  host.innerHTML = "";
  host.classList.add("svg-chart");
  const svg = svgEl("svg", {
    viewBox: `0 0 ${box.width} ${box.height}`,
    width: "100%",
    height: box.height,
    role: "img",
    "aria-label": model.title || "Bar chart",
  });
  drawGrid(svg, box, scale);
  drawMonthLabels(svg, box, model.monthLabels, monthTickIndexes(monthCount, box.plotW));

  const groupW = box.plotW / Math.max(monthCount, 1);
  const slotW = groupW * 0.72;
  const gap = groupW * 0.14;

  model.months.forEach((month, monthIndex) => {
    const x0 = box.left + monthIndex * groupW;
    if (stacked) {
      // Spending stacks up from zero; credits stack down from it, so a month
      // with a refund shows both the purchase and the money that came back.
      let up = 0;
      let down = 0;
      // Largest segment of this month at the bottom, descending upward.
      for (const item of stackedOrder(series, monthIndex)) {
        const value = Number(item.values[monthIndex]) || 0;
        const from = value >= 0 ? up : down;
        const to = from + value;
        if (value >= 0) up = to;
        else down = to;
        const y1 = yPos(to, scale, box);
        const y0 = yPos(from, scale, box);
        const dim = highlight && highlight !== item.name;
        const active =
          selected && selected.month === month && (selected.category === item.name || selected.card === item.name);
        const rect = svgEl("rect", {
          x: x0 + gap,
          y: Math.min(y1, y0),
          width: Math.max(2, slotW),
          height: Math.max(1, Math.abs(y0 - y1)),
          fill: item.color,
          opacity: dim ? 0.28 : 1,
          class: `chart-seg${active ? " active" : ""}`,
          tabindex: 0,
          role: "button",
          "data-month": month,
          "data-series": item.name,
          "aria-label": `${model.monthLabels[monthIndex]} ${item.name} ${compactMoney(value)}`,
        });
        svg.appendChild(rect);
      }
    } else {
      const barW = Math.max(2, slotW / Math.max(series.length, 1) - 1);
      series.forEach((item, seriesIndex) => {
        const value = Number(item.values[monthIndex]) || 0;
        const y1 = yPos(Math.max(value, 0), scale, box);
        const y0 = yPos(0, scale, box);
        const dim = highlight && highlight !== item.name;
        const active = selected && selected.month === month && selected.card === item.name;
        const rect = svgEl("rect", {
          x: x0 + gap + seriesIndex * (barW + 1),
          y: Math.min(y1, y0),
          width: barW,
          height: Math.max(1, Math.abs(y0 - y1)),
          fill: item.color,
          opacity: dim ? 0.28 : value ? 1 : 0.2,
          class: `chart-seg${active ? " active" : ""}`,
          tabindex: 0,
          role: "button",
          "data-month": month,
          "data-series": item.name,
          "aria-label": `${model.monthLabels[monthIndex]} ${item.name} ${compactMoney(value)}`,
        });
        svg.appendChild(rect);
      });
    }
  });

  if (Array.isArray(model.ma)) {
    const points = [];
    model.ma.forEach((value, index) => {
      if (value == null) return;
      const x = box.left + (index + 0.5) * groupW;
      const y = yPos(value, scale, box);
      points.push(`${x},${y}`);
      svg.appendChild(svgEl("circle", { cx: x, cy: y, r: 3, fill: model.maColor || MA_COLOR }));
    });
    if (points.length > 1) {
      svg.appendChild(
        svgEl("polyline", {
          points: points.join(" "),
          fill: "none",
          stroke: model.maColor || MA_COLOR,
          "stroke-width": 2.2,
        }),
      );
    }
  }

  if (model.avg != null && monthCount) {
    const y = yPos(model.avg, scale, box);
    svg.appendChild(
      svgEl("line", {
        x1: box.left,
        x2: box.left + box.plotW,
        y1: y,
        y2: y,
        stroke: model.avgColor || AVG_COLOR,
        "stroke-width": 1.6,
        "stroke-dasharray": "4 4",
      }),
    );
  }

  host.appendChild(svg);
  ensureTooltip(host);

  const tooltipHtml = (monthIndex, seriesName) => {
    const monthLabel = model.monthLabels[monthIndex];
    if (seriesName) {
      const item = model.series.find((entry) => entry.name === seriesName);
      const value = item ? item.values[monthIndex] : 0;
      const monthTotal = stacked
        ? model.series.reduce((sum, entry) => sum + (Number(entry.values[monthIndex]) || 0), 0)
        : model.totals?.[monthIndex];
      const pct = monthTotal ? (100 * value) / Math.abs(monthTotal) : 0;
      return `<strong>${escapeHtml(monthLabel)}</strong><br>${escapeHtml(seriesName)}: ${escapeHtml(compactMoney(value))}<br>${pct.toFixed(1)}% of month`;
    }
    const lines = model.series
      .map((entry) => `${escapeHtml(entry.name)}: ${escapeHtml(compactMoney(entry.values[monthIndex] || 0))}`)
      .join("<br>");
    return `<strong>${escapeHtml(monthLabel)}</strong><br>${lines}`;
  };

  const handlePoint = (event, activate) => {
    const target = event.target.closest?.("[data-series]") || event.target;
    const seriesName = target?.getAttribute?.("data-series");
    const month = target?.getAttribute?.("data-month");
    if (!seriesName || !month) {
      if (!activate) hideTooltip(host);
      return;
    }
    const monthIndex = model.months.indexOf(month);
    showTooltip(host, tooltipHtml(monthIndex, seriesName), event.clientX || 0, event.clientY || 0);
    if (activate && onSegmentClick) onSegmentClick({ month, series: seriesName });
  };

  svg.addEventListener("pointermove", (event) => handlePoint(event, false));
  svg.addEventListener("pointerleave", () => hideTooltip(host));
  svg.addEventListener("click", (event) => handlePoint(event, true));
  svg.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target;
    if (!target?.getAttribute?.("data-series")) return;
    event.preventDefault();
    handlePoint({ target, clientX: 0, clientY: 0 }, true);
  });
}

export function renderLineChart(host, model, options = {}) {
  if (!host) return;
  const {
    hidden = [],
    highlight = null,
    selected = null,
    onPointClick = null,
    height = window.innerWidth < 768 ? 280 : 340,
  } = options;
  const series = visibleSeries(model.series, hidden);
  const dataMax = groupedMax(series.length ? series : model.series);
  const scale = niceScale(Math.max(dataMax, 1));
  const box = chartBox(host, { height });
  host.innerHTML = "";
  host.classList.add("svg-chart");
  const svg = svgEl("svg", {
    viewBox: `0 0 ${box.width} ${box.height}`,
    width: "100%",
    height: box.height,
    role: "img",
    "aria-label": model.monthlyTitle || "Line chart",
  });
  drawGrid(svg, box, scale);
  drawMonthLabels(svg, box, model.monthLabels, monthTickIndexes(model.months.length, box.plotW));

  const groupW = box.plotW / Math.max(model.months.length, 1);
  const cross = svgEl("line", {
    class: "chart-crosshair hidden",
    y1: box.top,
    y2: box.top + box.plotH,
    stroke: "rgba(231, 236, 243, 0.28)",
    "stroke-width": 1,
  });
  svg.appendChild(cross);

  series.forEach((item) => {
    const dim = highlight && highlight !== item.name;
    const points = item.values.map((value, index) => {
      const x = box.left + (index + 0.5) * groupW;
      const y = yPos(Number(value) || 0, scale, box);
      return [x, y];
    });
    svg.appendChild(
      svgEl("polyline", {
        points: points.map((point) => point.join(",")).join(" "),
        fill: "none",
        stroke: item.color,
        "stroke-width": highlight === item.name ? 2.8 : 2,
        opacity: dim ? 0.18 : 1,
      }),
    );
    points.forEach(([x, y], index) => {
      const active = selected && selected.month === model.months[index] && selected.category === item.name;
      svg.appendChild(
        svgEl("circle", {
          cx: x,
          cy: y,
          r: active ? 5 : 3.4,
          fill: item.color,
          opacity: dim ? 0.18 : 1,
          class: `chart-seg${active ? " active" : ""}`,
          tabindex: 0,
          role: "button",
          "data-month": model.months[index],
          "data-series": item.name,
          "aria-label": `${model.monthLabels[index]} ${item.name} ${compactMoney(item.values[index] || 0)}`,
        }),
      );
    });
  });

  host.appendChild(svg);
  ensureTooltip(host);

  const nearestMonth = (clientX) => {
    const rect = svg.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * box.width;
    const index = Math.round((x - box.left) / groupW - 0.5);
    return Math.max(0, Math.min(model.months.length - 1, index));
  };

  const monthTooltip = (index) => {
    const focus = highlight ? series.filter((item) => item.name === highlight) : series;
    const lines = (focus.length ? focus : series)
      .map((item) => `${escapeHtml(item.name)}: ${escapeHtml(compactMoney(item.values[index] || 0))}`)
      .join("<br>");
    return `<strong>${escapeHtml(model.monthLabels[index])}</strong><br>${lines}`;
  };

  svg.addEventListener("pointermove", (event) => {
    const index = nearestMonth(event.clientX);
    const x = box.left + (index + 0.5) * groupW;
    cross.classList.remove("hidden");
    cross.setAttribute("x1", x);
    cross.setAttribute("x2", x);
    const target = event.target.closest?.("[data-series]");
    if (target) {
      const month = target.getAttribute("data-month");
      const name = target.getAttribute("data-series");
      const monthIndex = model.months.indexOf(month);
      const item = model.series.find((entry) => entry.name === name);
      showTooltip(
        host,
        `<strong>${escapeHtml(model.monthLabels[monthIndex])}</strong><br>${escapeHtml(name)}: ${escapeHtml(compactMoney(item?.values[monthIndex] || 0))}`,
        event.clientX,
        event.clientY,
      );
    } else {
      showTooltip(host, monthTooltip(index), event.clientX, event.clientY);
    }
  });
  svg.addEventListener("pointerleave", () => {
    hideTooltip(host);
    cross.classList.add("hidden");
  });
  svg.addEventListener("click", (event) => {
    const target = event.target.closest?.("[data-series]");
    if (target && onPointClick) {
      onPointClick({ month: target.getAttribute("data-month"), series: target.getAttribute("data-series") });
      return;
    }
    const index = nearestMonth(event.clientX);
    if (onPointClick && highlight) onPointClick({ month: model.months[index], series: highlight });
  });
  svg.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target;
    if (!target?.getAttribute?.("data-series") || !onPointClick) return;
    event.preventDefault();
    onPointClick({ month: target.getAttribute("data-month"), series: target.getAttribute("data-series") });
  });
}
