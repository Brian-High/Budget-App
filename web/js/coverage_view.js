/** Gantt-style statement coverage timeline for the Statements page.
 *
 * One row per card, and one continuous bar per row, in three stretches:
 *
 *   spending — solid in the card's colour
 *   quiet    — blank, so the bar visibly carries on through it
 *   missing  — red hatch, because a statement is probably absent
 *
 * Only one of the three is a warning. A quiet stretch means the statements are
 * there and the card simply had no spending, so it is drawn as a gap in the
 * fill rather than as something to act on; red is reserved for the stretches a
 * visitor can fix by uploading a statement.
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

/**
 * The widest stretch of time the chart ever shows at once, in months.
 *
 * Beyond this the timeline scrolls inside its container instead of squeezing
 * three years into a phone. Two years is the point where a month is still wide
 * enough to see a gap in, and it matches how far back a statement folder
 * usually goes.
 */
export const MAX_VISIBLE_MONTHS = 24;

/** At or below this container width the names sit above their bars. */
export const NARROW_WIDTH = 600;

/**
 * The red hatch's tile and stripe width, in px.
 *
 * The stripes cover a bit over half the tile. At 12px bar height on a phone,
 * anything sparser reads as a tint rather than as a warning; anything denser
 * turns into a solid block and loses the hatch.
 */
export const HATCH_TILE = 6;
export const HATCH_STROKE = 3.2;

/** The faint outline that keeps a blank "no spending" stretch in the bar. */
const QUIET_OUTLINE = "var(--chart-label)";

const ROW_H = 34;
const TOP = 26;
const BOTTOM = 26;
/** Row metrics when the name sits above the bar instead of beside it. */
const STACK_ROW_H = 46;
const STACK_TOP = 10;
const STACK_BAR_H = 12;
/** Room for the card name, plus the gutter that keeps it off the left edge.
 * Wide enough for a bank account's own name with its digits ("Checking ••3756"),
 * which is one character longer than any card name the app ships with. */
export const LABEL_W = 112;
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
 * How wide the timeline is drawn, and how far it can scroll.
 *
 * The cap is on *time*, not pixels: at most `MAX_VISIBLE_MONTHS` months are on
 * screen at once. Under that the chart fits its container exactly. Past it the
 * plot grows in proportion — so the visible window is always two years wide —
 * and the container scrolls to reveal the rest.
 *
 * Doing it this way means a three-year range on a desktop fills the container
 * (24 months across it, the rest scrolled off) instead of being squeezed into a
 * narrow strip with dead space beside it.
 *
 * @param {object} options
 * @param {number} options.width        container width in px
 * @param {number} options.monthCount   months in the model
 * @param {number} options.labelWidth   left label column (0 when names sit above)
 * @returns {{contentWidth:number, plotW:number, scrolls:boolean, maxScroll:number, visibleMonths:number}}
 */
export function timelineWidth({ width, monthCount, labelWidth = LABEL_W }) {
  const usable = Math.max(40, width - labelWidth - 8);
  const months = Math.max(1, monthCount);
  const scrolls = months > MAX_VISIBLE_MONTHS;
  const plotW = scrolls ? Math.round((usable * months) / MAX_VISIBLE_MONTHS) : usable;
  const contentWidth = plotW + labelWidth + 8;
  return {
    contentWidth,
    plotW,
    scrolls,
    maxScroll: scrolls ? contentWidth - width : 0,
    // How much time is on screen at once, which is the cap when scrolling.
    visibleMonths: Math.min(months, MAX_VISIBLE_MONTHS),
  };
}

/**
 * Pure layout maths for the timeline.
 *
 * @param {object} model  buildCoverageModel() output
 * @param {object} options
 * @param {number} options.width  drawing width in px
 * @returns {{width:number,height:number,rows:Array,ticks:Array,labelW:number}}
 */
export function coverageGeometry(model, { width = 640, labelWidth = null } = {}) {
  const cards = model?.cards || [];
  const range = model?.range || {};
  const months = model?.months || [];
  const startDay = range.startDay;
  const endDay = range.endDay;
  const span = startDay == null || endDay == null ? 0 : Math.max(1, endDay - startDay + 1);

  // A phone puts the name above the bar so the timeline gets the whole width.
  const stacked = labelWidth == null ? width < NARROW_WIDTH : labelWidth === 0;
  const labelCol = stacked ? 0 : labelWidth ?? LABEL_W;
  const timing = timelineWidth({ width, monthCount: months.length, labelWidth: labelCol });
  // With no label column the plot starts at the very edge, so the first and
  // last tick labels need a gutter of their own or they are cut in half.
  const pad = stacked ? 16 : 0;
  const plotLeft = labelCol + pad;
  const plotW = Math.max(40, timing.plotW - pad * 2);

  const rowH = stacked ? STACK_ROW_H : ROW_H;
  const rowTop = stacked ? STACK_TOP : TOP;
  const barH = stacked ? STACK_BAR_H : 12;

  const x = (day) => plotLeft + ((day - startDay) / span) * plotW;

  const rows = cards.map((card, index) => {
    const top = rowTop + index * rowH;
    const barTop = stacked ? top + 18 : top + (rowH - 10 - barH) / 2;
    // Above the bar the name has the whole plot width to run in; beside it, only
    // the label column.
    const labelRoom = stacked ? plotW : plotLeft - LABEL_PAD - 6;
    const label = fitLabel(card.name, labelRoom);
    const color = card.color || cardColor(card.name, index);
    const segments = (card.segments || []).map((segment) => ({
      kind: segment.kind,
      x: x(segment.startDay),
      // +1 day so a one-day segment is never zero-width.
      w: Math.max(2, x(segment.endDay + 1) - x(segment.startDay)),
      startDay: segment.startDay,
      endDay: segment.endDay,
      // `color` is the segment's own ink: the card colour for spending, the
      // warning red for missing. A quiet stretch has no fill at all and is
      // drawn with the faint outline instead, so this value is unused for it.
      color: segment.kind === "spending" ? color : MISSING_COLOR,
    }));
    return {
      name: card.name,
      label: label.text,
      labelTruncated: label.truncated,
      labelX: LABEL_PAD,
      labelY: stacked ? top + 11 : barTop + barH / 2 + 4,
      color,
      top,
      barTop,
      barH,
      midY: barTop + barH / 2,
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

  const ticks = monthTickBudget(plotW, months.length).map((index) => {
    const ym = months[index];
    const day = toDayNumber(`${ym}-01`);
    return {
      x: x(day),
      label: monthTickLabel(ym, { withYear: Boolean(range.multiYear) }),
      ym,
    };
  });

  const height = rowTop + Math.max(1, cards.length) * rowH + BOTTOM;
  return {
    width: timing.contentWidth,
    height,
    plotLeft,
    plotW,
    rows,
    ticks,
    labelW: plotLeft,
    span,
    stacked,
    scrolls: timing.scrolls,
    maxScroll: timing.maxScroll,
  };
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
 * solid run says which files cover it, a blank run says the statements are
 * there but the card was quiet, and the red hatch says a statement is probably
 * missing and what to do about it.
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
 * Which status-row tone a card's status maps to.
 *
 * Only a missing statement is a problem. A quiet stretch is informational —
 * the statements are there and the card simply had no spending — so it gets
 * the calm tone and no tint, matching how the chart draws it blank.
 */
export function statusTone(status) {
  if (!status) return "ok";
  if (status.kind === "gap") return "gap";
  if (status.kind === "quiet") return "calm";
  if (status.kind === "ends-early" || status.kind === "starts-late") return "warn";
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

/** Unique per mount, so two charts on a page never share a hatch. */
let patternSeq = 0;
function patternId() {
  return `coverage-hatch-${patternSeq}`;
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
 * The chart owns a scroll container inside `host` so that a range wider than
 * the cap scrolls horizontally without taking the legend or the status list
 * with it. `host` stays the positioning context for the tooltip.
 *
 * @param {HTMLElement} host
 * @param {object} model  buildCoverageModel() output
 */
export function mountCoverage(host, model) {
  if (!host) return;
  host.classList.add("svg-chart", "coverage-chart");
  const tooltip = ensureTooltip(host);
  host.innerHTML = "";
  host.appendChild(tooltip);
  if (!model?.cards?.length) return;
  patternSeq += 1;

  const width = Math.max(280, Math.round(host.clientWidth || host.parentElement?.clientWidth || 320));
  const geo = coverageGeometry(model, { width });
  const multiYear = Boolean(model.range?.multiYear);

  // A scrolling chart gets a gutter so its last tick label is not cut off.
  const gutter = geo.scrolls ? 14 : 0;
  const svgW = geo.width + gutter;

  const svg = el("svg", {
    viewBox: `0 0 ${svgW} ${geo.height}`,
    width: geo.scrolls ? svgW : "100%",
    height: geo.height,
    role: "img",
    "aria-label": `Statement coverage for ${model.cards.length} card${model.cards.length === 1 ? "" : "s"}`,
  });

  // The hatch that means "a statement is probably missing here": dense red
  // diagonal stripes over a transparent base, so it reads as a warning at bar
  // height even on a phone. The stripes cover roughly half the tile — dense
  // enough to be unmistakable, open enough that it is still visibly a hatch
  // rather than a solid block.
  const defs = el("defs", {});
  const pattern = el("pattern", {
    id: patternId(),
    width: HATCH_TILE,
    height: HATCH_TILE,
    patternUnits: "userSpaceOnUse",
    patternTransform: "rotate(45)",
  });
  pattern.appendChild(el("rect", { width: HATCH_TILE, height: HATCH_TILE, fill: "transparent" }));
  pattern.appendChild(
    el("line", {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: HATCH_TILE,
      stroke: MISSING_COLOR,
      "stroke-width": HATCH_STROKE,
      "stroke-opacity": 0.95,
    }),
  );
  defs.appendChild(pattern);
  svg.appendChild(defs);

  // Month grid: a faint line per tick, behind everything else.
  for (const tick of geo.ticks) {
    svg.appendChild(
      el("line", {
        x1: tick.x,
        x2: tick.x,
        y1: geo.stacked ? 0 : TOP - 6,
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

  geo.rows.forEach((row) => {
    // The card name: above the bar on a phone so the timeline gets the whole
    // width, or in the left column when there is room for one. A scrolling
    // chart draws its names in the sticky overlay instead, so they stay put.
    if (!geo.scrolls) {
      const name = el("text", {
        x: row.labelX,
        y: row.labelY,
        fill: CHROME.label,
        "font-size": geo.stacked ? 10.5 : 11,
        "font-weight": 600,
        class: "coverage-row-label",
      });
      name.textContent = row.label;
      if (row.labelTruncated) {
        const title = el("title", {});
        title.textContent = row.name;
        name.appendChild(title);
        name.setAttribute("aria-label", row.name);
      }
      svg.appendChild(name);
    }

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

    // One continuous bar per card: solid in the card's colour where there is
    // spending, blank (just a faint outline) where the statements cover the
    // dates but the card was quiet, red-hatched where we think a statement is
    // missing.
    row.segments.forEach((segment, index) => {
      const first = index === 0;
      const last = index === row.segments.length - 1;
      const quiet = segment.kind === "quiet";
      // Only the two outer ends are rounded, so the run reads as one bar
      // rather than as beads on a string.
      const rect = el("rect", {
        x: segment.x,
        y: row.barTop,
        width: Math.max(1, segment.w),
        height: row.barH,
        rx: first || last ? 4 : 0,
        ry: first || last ? 4 : 0,
        fill: quiet ? "transparent" : segment.kind === "missing" ? `url(#${patternId()})` : segment.color,
        // The outline is what keeps a blank stretch reading as part of the
        // same bar: faint for quiet, red for missing.
        stroke: quiet ? QUIET_OUTLINE : segment.kind === "missing" ? MISSING_COLOR : null,
        "stroke-width": quiet || segment.kind === "missing" ? 1 : null,
        "stroke-opacity": quiet ? 0.35 : segment.kind === "missing" ? 0.85 : null,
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

  const scroller = document.createElement("div");
  scroller.className = "coverage-scroll";
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "group");
  scroller.setAttribute("aria-label", "Coverage timeline, scrolls to see earlier months");
  scroller.appendChild(svg);
  host.appendChild(scroller);

  // When the timeline scrolls, the card names are lifted out of it and pinned
  // to the left edge of the visible window. A name that scrolls away with the
  // bars would leave a row of anonymous coloured strips.
  if (geo.scrolls) {
    const sticky = document.createElement("div");
    sticky.className = `coverage-sticky-labels${geo.stacked ? " stacked" : ""}`;
    sticky.setAttribute("aria-hidden", "true");
    // On a phone the names sit above their bars, so the overlay only needs a
    // chip behind each name; on a wide chart it is exactly the label column.
    const overlayW = geo.stacked ? 104 : geo.labelW;
    sticky.style.width = `${overlayW}px`;
    // Stop at the end of the plot, so the legend below is never faded out.
    sticky.style.height = `${geo.height}px`;
    for (const row of geo.rows) {
      const item = document.createElement("span");
      item.className = "coverage-sticky-label";
      item.textContent = row.label;
      item.style.top = `${row.labelY - 11}px`;
      item.style.maxWidth = `${overlayW - 12}px`;
      item.title = row.name;
      sticky.appendChild(item);
    }
    host.appendChild(sticky);
  }
  host.insertAdjacentHTML("beforeend", legendHtml());

  // Open on the most recent months: the end of the data is what the visitor is
  // usually looking for, and it is where a missing statement shows up.
  if (geo.scrolls) {
    scroller.scrollLeft = scroller.scrollWidth - scroller.clientWidth;
    host.classList.add("is-scrollable");
  } else {
    host.classList.remove("is-scrollable");
  }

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
