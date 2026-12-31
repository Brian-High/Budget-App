/** Gantt-style statement coverage timeline for the Statements page.
 *
 * One row per card, and one continuous bar per row: solid where a file covers
 * the dates and the card was used, hatched where a file covers them but the
 * card was quiet, and red where no file covers them — a hole between statements
 * or a tail after the last one. That makes the actionable thing, a missing
 * statement, the only thing on the chart that is red.
 *
 * The geometry is a pure function (`coverageGeometry`) so it can be tested
 * without a DOM; `mountCoverage` only draws it.
 */

import { cardColor, MISSING_COLOR } from "./palette.js";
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
const TOP = 26;
const BOTTOM = 26;
/** Room for the card name, plus the gutter that keeps it off the left edge. */
export const LABEL_W = 92;
export const LABEL_PAD = 8;
/** Approximate width of one character at the 11px label size. */
export const LABEL_CHAR_W = 6.2;

function el(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

/**
 * Fit a card name into the label column.
 *
 * Names are cut with an ellipsis rather than allowed to run off the left edge,
 * which is what happened when "Journey" was drawn at x=0 and lost its J.
 * Returns the text to draw and whether it was shortened.
 */
export function fitLabel(name, maxWidth, { charWidth = LABEL_CHAR_W } = {}) {
  const text = String(name ?? "");
  const room = Math.max(1, Math.floor(maxWidth / charWidth));
  if (text.length <= room) return { text, truncated: false };
  if (room <= 1) return { text: "…", truncated: true };
  return { text: `${text.slice(0, room - 1).trimEnd()}…`, truncated: true };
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
    const barTop = top + (ROW_H - 10 - BAR_H) / 2;
    const label = fitLabel(card.name, plotLeft - LABEL_PAD - 6);
    const color = card.color || cardColor(card.name, index);
    const segments = (card.segments || []).map((segment) => ({
      kind: segment.kind,
      x: x(segment.startDay),
      // +1 day so a one-day segment is never zero-width.
      w: Math.max(2, x(segment.endDay + 1) - x(segment.startDay)),
      startDay: segment.startDay,
      endDay: segment.endDay,
      color: segment.kind === "missing" ? MISSING_COLOR : color,
    }));
    return {
      name: card.name,
      label: label.text,
      labelTruncated: label.truncated,
      labelX: LABEL_PAD,
      color,
      top,
      barTop,
      midY: barTop + BAR_H / 2,
      status: card.status,
      segments,
      /** The files behind this row, for the tooltip on solid stretches. */
      files: (card.bars || []).map((bar) => ({
        file: bar.file,
        startDay: bar.startDay,
        endDay: bar.endDay,
        count: bar.count,
      })),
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

/**
 * Which month labels fit: every one, or every Nth.
 *
 * Two rules, both needed. The step keeps the labels evenly spread, and the
 * second pass drops any label that would still sit too close to the previous
 * one — which is what "Nov" and "Dec" did when the data ended on Dec 28 and
 * both ticks landed within a few pixels of each other.
 *
 * The final month is kept when it has room, because "where the data stops" is
 * the most useful thing on the axis. If it has no room it is dropped rather
 * than allowed to collide; the coverage bars already show the end date, and the
 * per-card status spells it out.
 */
export function monthTickBudget(plotW, count, { charWidth = 5.6, gap = 8 } = {}) {
  if (!count) return [];
  const perLabel = plotW < 420 ? 34 : 46;
  const budget = Math.max(2, Math.floor(plotW / perLabel));
  const step = count <= budget ? 1 : Math.ceil(count / budget);
  const candidates = [];
  for (let i = 0; i < count; i += step) candidates.push(i);
  const last = count - 1;
  if (candidates[candidates.length - 1] !== last) candidates.push(last);

  const slot = plotW / Math.max(count, 1);
  const minGap = Math.max(charWidth * 3 + gap, slot * 0.9);
  const kept = [];
  for (const index of candidates) {
    const previous = kept[kept.length - 1];
    if (previous != null && (index - previous) * slot < minGap) continue;
    kept.push(index);
  }
  return kept;
}

/** The files whose dates fall inside a solid stretch, longest first. */
export function filesInSegment(files, segment) {
  return (files || [])
    .filter((file) => file.startDay <= segment.endDay && file.endDay >= segment.startDay)
    .sort((a, b) => b.endDay - b.startDay - (a.endDay - a.startDay));
}

/**
 * Tooltip copy for one stretch of a card's bar.
 *
 * The three kinds answer three different questions, so the copy differs: a
 * solid run says which files cover it, a hatch says the statements are there
 * but the card was quiet, and red says a statement is probably missing and
 * what to do about it.
 */
export function segmentTooltip(segment, { card = {}, files = [], multiYear = false } = {}) {
  const span = shortSpan(dayIso(segment.startDay), dayIso(segment.endDay), { withYear: multiYear });
  const name = escapeHtml(card.name || "This card");
  const days = segment.endDay - segment.startDay + 1;
  if (segment.kind === "missing") {
    return [
      `<strong>${escapeHtml(span)} — likely missing</strong>`,
      `No statement covers ${escapeHtml(span)} for ${name}.`,
      "Upload that period's statement to fill it in.",
    ].join("<br>");
  }
  if (segment.kind === "quiet") {
    return [
      `<strong>${escapeHtml(span)} — no spending</strong>`,
      `The statements cover these ${days} days; ${name} was just quiet.`,
    ].join("<br>");
  }
  const covering = filesInSegment(files, segment);
  const noun = covering.length === 1 ? "file" : "files";
  const list = covering.map((file) => escapeHtml(file.file)).join(", ");
  const transactions = covering.reduce((sum, file) => sum + (Number(file.count) || 0), 0);
  const tx = transactions === 1 ? "transaction" : "transactions";
  return [
    `<strong>${escapeHtml(span)} — spending</strong>`,
    covering.length ? `Covered by ${covering.length} ${noun}: ${list}.` : `Covered by ${name}'s statements.`,
    `${transactions.toLocaleString("en-US")} ${tx} in the files that cover it.`,
  ].join("<br>");
}

/** The three-way key under the chart, one entry per segment kind. */
export const LEGEND = [
  { kind: "spending", label: "Spending" },
  { kind: "quiet", label: "No spending" },
  { kind: "missing", label: "Likely missing" },
];

/** The `aria-label` for a segment, with the tooltip's markup stripped. */
function plain(html) {
  return html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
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

/** Unique per row, and per mount so two charts on a page never share a hatch. */
let patternSeq = 0;
function patternId(index) {
  return `coverage-hatch-${patternSeq}-${index}`;
}

function legendHtml() {
  return `<ul class="coverage-legend">
    ${LEGEND.map(
      (entry) => `<li class="coverage-legend-item ${entry.kind}">
        <span class="coverage-swatch ${entry.kind}" aria-hidden="true"></span>${escapeHtml(entry.label)}
      </li>`,
    ).join("")}
  </ul>`;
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
  patternSeq += 1;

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

  // The hatch for "no spending": diagonal stripes in the card's own colour at
  // low opacity, so a quiet stretch still reads as that card's row.
  const defs = el("defs", {});
  geo.rows.forEach((row, index) => {
    const pattern = el("pattern", {
      id: patternId(index),
      width: 6,
      height: 6,
      patternUnits: "userSpaceOnUse",
      patternTransform: "rotate(45)",
    });
    pattern.appendChild(el("rect", { width: 6, height: 6, fill: "transparent" }));
    pattern.appendChild(el("line", { x1: 0, y1: 0, x2: 0, y2: 6, stroke: row.color, "stroke-width": 2.5, "stroke-opacity": 0.55 }));
    defs.appendChild(pattern);
  });
  svg.appendChild(defs);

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

  geo.rows.forEach((row, rowIndex) => {
    // Card name on the left, inside the padded label column so it can never
    // run off the edge. A name too long for the column ends in an ellipsis.
    const name = el("text", {
      x: row.labelX,
      y: row.midY + 4,
      fill: CHROME.label,
      "font-size": 11,
      "font-weight": 600,
    });
    name.textContent = row.label;
    if (row.labelTruncated) {
      const title = el("title", {});
      title.textContent = row.name;
      name.appendChild(title);
      name.setAttribute("aria-label", row.name);
    }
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

    // One continuous bar per card: solid where there is spending, hatched where
    // the statements cover the dates but the card was quiet, red where we think
    // a statement is missing.
    row.segments.forEach((segment, index) => {
      const first = index === 0;
      const last = index === row.segments.length - 1;
      // Only the two outer ends are rounded, so the run reads as one bar
      // rather than as beads on a string.
      const rect = el("rect", {
        x: segment.x,
        y: row.barTop,
        width: Math.max(1, segment.w),
        height: BAR_H,
        rx: first || last ? 4 : 0,
        ry: first || last ? 4 : 0,
        fill: segment.kind === "quiet" ? `url(#${patternId(rowIndex)})` : segment.color,
        stroke: segment.kind === "quiet" ? segment.color : null,
        "stroke-width": segment.kind === "quiet" ? 1 : null,
        "data-kind": segment.kind,
        "data-card": row.name,
        "data-start-day": segment.startDay,
        "data-end-day": segment.endDay,
        class: `coverage-seg ${segment.kind}`,
        tabindex: 0,
        role: "img",
        "aria-label": plain(segmentTooltip(segment, { card: row, files: row.files, multiYear })),
      });
      svg.appendChild(rect);
    });
  });

  host.appendChild(svg);
  host.insertAdjacentHTML("beforeend", legendHtml());

  // Hover and tap both show the same tooltip; tapping is what a phone can do.
  const rowByName = new Map(geo.rows.map((row) => [row.name, row]));

  const show = (event) => {
    const target = event.target.closest?.("[data-kind]");
    if (!target) return;
    const row = rowByName.get(target.getAttribute("data-card"));
    const startDay = Number(target.getAttribute("data-start-day"));
    const endDay = Number(target.getAttribute("data-end-day"));
    const segment = row?.segments.find((entry) => entry.startDay === startDay && entry.endDay === endDay);
    if (!segment) return;
    placeTooltip(
      host,
      segmentTooltip(segment, { card: row, files: row.files, multiYear }),
      event.clientX || 0,
      event.clientY || 0,
    );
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
