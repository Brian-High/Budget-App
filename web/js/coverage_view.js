/** Gantt-style statement coverage timeline for the Statements page.
 *
 * One row per card. Each uploaded file is a bar spanning the dates it covers;
 * files that overlap stack onto their own lane. Holes in the coverage are drawn
 * as hatched bands behind the bars, so a gap reads as a break in the timeline
 * rather than as something the visitor has to infer from bar ends.
 *
 * The geometry is a pure function (`coverageGeometry`) so it can be tested
 * without a DOM; `mountCoverage` only draws it.
 */

import { cardColor } from "./palette.js";
import { escapeHtml } from "./tx_list.js";
import { monthTickLabel, shortSpan, toDayNumber } from "./coverage.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const CHROME = {
  grid: "var(--chart-grid)",
  axis: "var(--chart-axis)",
  tick: "var(--chart-tick)",
  label: "var(--chart-label)",
};

const ROW_H = 34;
const BAR_H = 12;
const BAR_GAP = 3;
const TOP = 26;
const BOTTOM = 26;
const LABEL_W = 76;

function el(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

/**
 * Pure layout maths for the timeline.
 *
 * @param {object} model  buildCoverageModel() output
 * @param {object} options
 * @param {number} options.width  drawing width in px
 * @returns {{width:number,height:number,rows:Array,ticks:Array,labelW:number}}
 */
export function coverageGeometry(model, { width = 640, labelWidth = LABEL_W } = {}) {
  const cards = model?.cards || [];
  const range = model?.range || {};
  const startDay = range.startDay;
  const endDay = range.endDay;
  const span = startDay == null || endDay == null ? 0 : Math.max(1, endDay - startDay + 1);
  const plotLeft = labelWidth;
  const plotW = Math.max(40, width - plotLeft - 8);

  const x = (day) => plotLeft + ((day - startDay) / span) * plotW;

  const rows = cards.map((card, index) => {
    const top = TOP + index * ROW_H;
    const lanes = Math.max(1, card.lanes || 1);
    const blockH = lanes * BAR_H + (lanes - 1) * BAR_GAP;
    const laneTop = top + Math.max(0, (ROW_H - 10 - blockH) / 2);
    return {
      name: card.name,
      color: card.color || cardColor(card.name, index),
      top,
      midY: top + (ROW_H - 10) / 2,
      status: card.status,
      gaps: (card.gapDays || []).map((gap) => ({
        x: x(gap.startDay),
        w: Math.max(2, x(gap.endDay + 1) - x(gap.startDay)),
        reason: gap.reason,
        startDay: gap.startDay,
        endDay: gap.endDay,
      })),
      bars: (card.bars || []).map((bar) => ({
        x: x(bar.startDay),
        w: Math.max(2, x(bar.endDay + 1) - x(bar.startDay)),
        y: laneTop + (bar.lane || 0) * (BAR_H + BAR_GAP),
        file: bar.file,
        startDay: bar.startDay,
        endDay: bar.endDay,
        count: bar.count,
        lane: bar.lane || 0,
      })),
      lanes,
    };
  });

  const months = model?.months || [];
  const ticks = monthTickBudget(plotW, months.length).map((index) => {
    const ym = months[index];
    const day = toDayNumber(`${ym}-01`);
    return {
      x: x(day),
      label: monthTickLabel(ym, { withYear: Boolean(range.multiYear) }),
      ym,
    };
  });

  const height = TOP + Math.max(1, cards.length) * ROW_H + BOTTOM;
  return { width, height, plotLeft, plotW, rows, ticks, labelW: plotLeft, span };
}

/** Which month labels fit: every one, or every Nth, always including the last. */
export function monthTickBudget(plotW, count) {
  if (!count) return [];
  const perLabel = plotW < 420 ? 34 : 46;
  const budget = Math.max(2, Math.floor(plotW / perLabel));
  if (count <= budget) return [...Array(count).keys()];
  const step = Math.ceil(count / budget);
  const indexes = [];
  for (let i = 0; i < count; i += step) indexes.push(i);
  if (indexes[indexes.length - 1] !== count - 1) indexes.push(count - 1);
  return indexes;
}

/** Tooltip copy for one file bar. */
export function barTooltip(bar, { multiYear = false } = {}) {
  const span = shortSpan(dayIso(bar.startDay), dayIso(bar.endDay), { withYear: multiYear });
  const noun = bar.count === 1 ? "transaction" : "transactions";
  return `<strong>${escapeHtml(bar.file)}</strong><br>${escapeHtml(span)}<br>${bar.count.toLocaleString("en-US")} ${noun}`;
}

/** Tooltip copy for one gap band. */
export function gapTooltip(gap, { multiYear = false } = {}) {
  const span = shortSpan(dayIso(gap.startDay), dayIso(gap.endDay), { withYear: multiYear });
  if (gap.reason === "quiet") {
    return `<strong>No spending ${escapeHtml(span)}</strong><br>The statements cover these dates; this card was just quiet.`;
  }
  return `<strong>No statements ${escapeHtml(span)}</strong><br>Upload that period's statement to fill it in.`;
}

function dayIso(day) {
  const date = new Date(day * 86400000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/**
 * A short caption for a card row, shown beside the bars on wide screens and
 * under the name on narrow ones.
 */
export function statusTone(status) {
  if (!status) return "ok";
  if (status.kind === "gap") return "gap";
  if (status.kind === "quiet" || status.kind === "ends-early" || status.kind === "starts-late") return "warn";
  return "ok";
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

function placeTooltip(host, html, clientX, clientY) {
  const tip = ensureTooltip(host);
  tip.innerHTML = html;
  tip.classList.remove("hidden");
  const rect = host.getBoundingClientRect();
  const left = Math.min(Math.max(8, clientX - rect.left + 12), Math.max(8, rect.width - tip.offsetWidth - 8));
  const top = Math.max(8, clientY - rect.top - tip.offsetHeight - 10);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function hideTooltip(host) {
  host.querySelector(".chart-tooltip")?.classList.add("hidden");
}

/**
 * Draw the timeline into `host`.
 *
 * @param {HTMLElement} host
 * @param {object} model  buildCoverageModel() output
 */
export function mountCoverage(host, model) {
  if (!host) return;
  host.classList.add("svg-chart", "coverage-chart");
  host.innerHTML = "";
  if (!model?.cards?.length) return;

  // The SVG is drawn at the width it will actually occupy, so a phone gets
  // fewer month labels instead of 12 squeezed into 280px.
  const width = Math.max(300, Math.round(host.clientWidth || host.parentElement?.clientWidth || 320));
  const geo = coverageGeometry(model, { width });
  const multiYear = Boolean(model.range?.multiYear);

  const svg = el("svg", {
    viewBox: `0 0 ${geo.width} ${geo.height}`,
    width: "100%",
    height: geo.height,
    role: "img",
    "aria-label": `Statement coverage for ${model.cards.length} card${model.cards.length === 1 ? "" : "s"}`,
  });

  // Month grid: a faint line per tick, behind everything else.
  for (const tick of geo.ticks) {
    svg.appendChild(
      el("line", {
        x1: tick.x,
        x2: tick.x,
        y1: TOP - 6,
        y2: geo.height - BOTTOM + 4,
        stroke: CHROME.grid,
        "stroke-width": 1,
      }),
    );
    const label = el("text", {
      x: tick.x,
      y: geo.height - 8,
      fill: CHROME.tick,
      "font-size": 10,
      "text-anchor": "middle",
    });
    label.textContent = tick.label;
    svg.appendChild(label);
  }

  for (const row of geo.rows) {
    // Card name on the left.
    const name = el("text", {
      x: 0,
      y: row.midY + 4,
      fill: CHROME.label,
      "font-size": 11,
      "font-weight": 600,
    });
    name.textContent = row.name.length > 11 ? `${row.name.slice(0, 10)}…` : row.name;
    svg.appendChild(name);

    // A hairline through the row keeps the timeline readable between bars.
    svg.appendChild(
      el("line", {
        x1: geo.plotLeft,
        x2: geo.plotLeft + geo.plotW,
        y1: row.midY,
        y2: row.midY,
        stroke: CHROME.axis,
        "stroke-width": 1,
        "stroke-dasharray": "2 3",
      }),
    );

    // Gap bands sit behind the bars, hatched so they read as "nothing here".
    for (const gap of row.gaps) {
      const band = el("rect", {
        x: gap.x,
        y: row.top,
        width: gap.w,
        height: ROW_H - 10,
        rx: 3,
        fill: gap.reason === "missing" ? "rgba(231, 194, 122, 0.16)" : "rgba(231, 236, 243, 0.05)",
        stroke: gap.reason === "missing" ? "rgba(231, 194, 122, 0.5)" : "rgba(231, 236, 243, 0.14)",
        "stroke-width": 1,
        class: `coverage-gap ${gap.reason}`,
        "data-gap": `${gap.startDay}-${gap.endDay}`,
        tabindex: 0,
        role: "img",
        "aria-label": gapTooltip(gap, { multiYear }).replace(/<[^>]+>/g, " "),
      });
      svg.appendChild(band);
    }

    for (const bar of row.bars) {
      const rect = el("rect", {
        x: bar.x,
        y: bar.y,
        width: bar.w,
        height: BAR_H,
        rx: 3,
        fill: row.color,
        class: "coverage-bar",
        "data-file": bar.file,
        "data-start": dayIso(bar.startDay),
        "data-end": dayIso(bar.endDay),
        tabindex: 0,
        role: "img",
        "aria-label": barTooltip(bar, { multiYear }).replace(/<[^>]+>/g, " "),
      });
      svg.appendChild(rect);
    }
  }

  host.appendChild(svg);

  // Hover and tap both show the same tooltip; tapping is what a phone can do.
  const barByFile = new Map();
  for (const card of model.cards) {
    for (const bar of card.bars || []) barByFile.set(bar.file, bar);
  }

  const show = (event) => {
    const target = event.target.closest?.("[data-file], [data-gap]");
    if (!target) return;
    let html = "";
    if (target.hasAttribute("data-file")) {
      const bar = barByFile.get(target.getAttribute("data-file"));
      if (bar) html = barTooltip(bar, { multiYear });
    } else {
      const [start, end] = String(target.getAttribute("data-gap")).split("-").map(Number);
      const reason = target.classList.contains("missing") ? "missing" : "quiet";
      html = gapTooltip({ startDay: start, endDay: end, reason }, { multiYear });
    }
    if (html) placeTooltip(host, html, event.clientX || 0, event.clientY || 0);
  };

  svg.addEventListener("pointermove", (event) => {
    // A finger cannot hover, so touch relies on the click handler below.
    if (event.pointerType === "touch") return;
    show(event);
  });
  svg.addEventListener("pointerleave", () => hideTooltip(host));
  svg.addEventListener("click", show);
  svg.addEventListener("focusin", (event) => {
    const target = event.target;
    if (!target?.getAttribute) return;
    const box = target.getBoundingClientRect();
    placeTooltip(host, target.getAttribute("aria-label") || "", box.left + box.width / 2, box.top);
  });
  svg.addEventListener("focusout", () => hideTooltip(host));
}
