/** Cash flow: the monthly in/out chart, the month detail, and the balance lines.
 *
 * Markup plus binding, and one SVG for the balance-over-time lines. The caller
 * supplies the transaction-list markup for an expanded group, so a charge seen
 * here is the same editable row it is everywhere else.
 */

import { cardColor } from "./palette.js";
import { escapeHtml, moneyExact } from "./tx_list.js";
import { IN, INVESTED, OUT, SIDE_LABELS, monthCountLabel } from "./cash_flow.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export function moneyWhole(n) {
  const value = Number(n) || 0;
  const abs = Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 0 });
  // A negative reads "−$500", never "$-500".
  return value < 0 ? `−$${abs}` : `$${abs}`;
}

/**
 * A savings rate as a person says it: "10.6%", or "−4%".
 *
 * One decimal always. A savings rate is the headline number of this view, and
 * "11%" for 10.56% hides the difference between a good year and a thin one.
 */
export function rateLabel(rate) {
  if (rate == null || !Number.isFinite(rate)) return "—";
  const pct = rate * 100;
  const rounded = Math.abs(pct).toFixed(1);
  return `${pct < 0 ? "−" : ""}${Number(rounded).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

/**
 * The numbers at the top: what came in, what went out, what was invested, and
 * what was kept.
 *
 * The savings rate is the year's net over its income, so it is the share of the
 * money that arrived which did not leave again. Money moved into a brokerage
 * counts as kept, which is the whole point of showing it beside the spending
 * rather than inside it.
 */
export function summaryHtml(model) {
  if (!model.monthCount) return "";
  const rate = model.savingsRate;
  const invested = Number(model.totalInvested) || 0;
  return `
    <div class="cf-metrics">
      <div class="cf-metric">
        <div class="label">Money in</div>
        <div class="value cf-in">${escapeHtml(moneyWhole(model.totalIn))}</div>
      </div>
      <div class="cf-metric">
        <div class="label">Money out</div>
        <div class="value cf-out">${escapeHtml(moneyWhole(model.totalOut))}</div>
      </div>
      ${
        invested
          ? `<div class="cf-metric">
        <div class="label">Invested</div>
        <div class="value cf-invested">${escapeHtml(moneyWhole(invested))}</div>
      </div>`
          : ""
      }
      <div class="cf-metric">
        <div class="label">Kept</div>
        <div class="value ${model.net < 0 ? "cf-net-down" : "cf-net-up"}">${escapeHtml(moneyWhole(model.net))}</div>
      </div>
      <div class="cf-metric">
        <div class="label">Savings rate</div>
        <div class="value">${escapeHtml(rateLabel(rate))}</div>
      </div>
    </div>
    ${rate ? "" : `<p class="caption cf-rate-note">${escapeHtml(rateNote(model))}</p>`}
    ${invested ? `<p class="caption cf-invested-note">Invested money counts as kept, not spent.</p>` : ""}`;
}

/**
 * Why the rate is a dash, and nothing else.
 *
 * The tiles already carry the three totals and the rate, so a sentence repeating
 * them says the same thing twice. A dash is the one value that cannot explain
 * itself, so it is the only case that gets a line.
 */
export function rateNote(model) {
  if (model.savingsRate != null) return "";
  return "Nothing came in over this range, so there is no savings rate to show.";
}

/**
 * The month bars: money in above the line, money out and money invested below.
 *
 * A single axis either side of a zero line, so a month where the two are close
 * reads as a short pair rather than two unrelated columns. The net line is drawn
 * on the same scale, which is what makes "this month was thin" visible.
 *
 * Investing is drawn as a second, stacked piece under the spending, in its own
 * colour, so a month's out side is "what I spent, and what I kept in a
 * brokerage" in one column rather than two charts to compare.
 */
export function chartHtml(model) {
  if (!model.months.length) return "";
  // Each side is scaled to the same peak so in and out are comparable. The out
  // side is spending plus investing, so the two stacked pieces fit the peak.
  const peak = Math.max(model.peak, 1);
  const barPct = (value) => `${Math.max(1.5, (value / peak) * 100).toFixed(1)}%`;
  const hasInvested = (model.totalInvested || 0) > 0;
  return `
    <div class="cf-chart" role="img" aria-label="${escapeHtml(chartLabel(model))}">
      <div class="cf-plot">
        <div class="cf-months">
          ${model.bars
            .map(
              (bar) => `
            <button
              type="button"
              class="cf-month${model.selected === bar.month ? " selected" : ""}"
              data-cf-month="${escapeHtml(bar.month)}"
              aria-pressed="${model.selected === bar.month ? "true" : "false"}"
              aria-label="${escapeHtml(bar.label)}: ${escapeHtml(moneyWhole(bar.in))} in, ${escapeHtml(moneyWhole(bar.out))} out, ${escapeHtml(moneyWhole(bar.net))} kept${bar.invested ? `, ${escapeHtml(moneyWhole(bar.invested))} invested` : ""}"
            >
              <span class="cf-side cf-side-in">
                <span class="cf-bar cf-bar-in" style="height:${barPct(bar.in)}"></span>
              </span>
              <span class="cf-zero" aria-hidden="true"></span>
              <span class="cf-side cf-side-out">
                <span class="cf-bar cf-bar-out" style="height:${barPct(bar.out)}"></span>
                ${bar.invested ? `<span class="cf-bar cf-bar-invested" style="height:${barPct(bar.invested)}"></span>` : ""}
              </span>
              <span class="cf-month-label">${escapeHtml(bar.short)}</span>
            </button>`,
            )
            .join("")}
        </div>
      </div>
      <ul class="cf-legend">
        <li><span class="cf-swatch cf-in"></span>${escapeHtml(SIDE_LABELS[IN])}</li>
        <li><span class="cf-swatch cf-out"></span>${escapeHtml(SIDE_LABELS[OUT])}</li>
        ${hasInvested ? `<li><span class="cf-swatch cf-invested"></span>Invested</li>` : ""}
        <li><span class="cf-swatch cf-net"></span>Kept</li>
      </ul>
      ${netChartHtml(model)}
    </div>`;
}

/** The chart's text alternative: the year in one sentence. */
export function chartLabel(model) {
  const invested = Number(model.totalInvested) || 0;
  const investedPart = invested ? `, ${moneyWhole(invested)} invested` : "";
  return `${monthCountLabel(model.monthCount)} of cash flow: ${moneyWhole(model.totalIn)} in, ${moneyWhole(model.totalOut)} out${investedPart}, ${moneyWhole(model.net)} kept.`;
}

/**
 * The net line under the bars.
 *
 * Kept as its own small chart rather than a third bar, because the point is the
 * shape of the year — which months were thin — and a line says that better than
 * a column of numbers.
 */
export function netChartHtml(model) {
  if (model.months.length < 2) return "";
  const peak = Math.max(model.netPeak, 1);
  // The bars are the picture; the label is what a screen reader gets. The
  // sentence underneath is only for the exception, so the label carries the
  // shape on its own.
  const label = netNote(model) || `What each of ${monthCountLabel(model.monthCount)} kept.`;
  return `
    <div class="cf-net" role="img" aria-label="${escapeHtml(label)}">
      <div class="cf-net-bars">
        ${model.bars
          .map((bar) => {
            const up = bar.net >= 0;
            const pct = `${Math.max(2, (Math.abs(bar.net) / peak) * 100).toFixed(1)}%`;
            return `<span class="cf-net-col" title="${escapeHtml(bar.label)}: ${escapeHtml(moneyWhole(bar.net))} kept">
              <span class="cf-net-half cf-net-up"><span class="cf-net-bar${up ? " on" : ""}" style="height:${up ? pct : "0"}"></span></span>
              <span class="cf-net-zero"></span>
              <span class="cf-net-half cf-net-down"><span class="cf-net-bar${up ? "" : " on down"}" style="height:${up ? "0" : pct}"></span></span>
            </span>`;
          })
          .join("")}
      </div>
      ${netNote(model) ? `<p class="caption cf-net-caption">${escapeHtml(netNote(model))}</p>` : ""}
    </div>`;
}

/**
 * The one case worth a sentence: a month that went backwards.
 *
 * Every month keeping something is the normal shape and the bars already show
 * it, so saying it is noise. A month that spent more than it took in is the
 * exception a person wants named.
 *
 * Money invested is money kept, so it is not what makes a month go backwards:
 * the note names what was spent against what came in, and the invested piece is
 * already drawn beside it.
 */
export function netNote(model) {
  const behind = (model.bars || []).filter((bar) => bar.net < 0);
  if (!behind.length) return "";
  if (behind.length === 1) return `${behind[0].label} went backwards: more out than in.`;
  const names = behind.map((bar) => bar.label);
  const last = names.pop();
  return `${names.join(", ")} and ${last} went backwards: more out than in.`;
}

/** The one-line summary of a selected month. */
function monthSummaryHtml(detail) {
  const invested = Number(detail.invested) || 0;
  return `
    <button type="button" class="cf-summary" data-cf-month-close aria-label="Close ${escapeHtml(detail.label)}">
      <span class="cf-summary-text">
        <span class="cf-summary-month">${escapeHtml(detail.label)}</span>
        <span class="cf-summary-count">${escapeHtml(moneyWhole(detail.in))} in · ${escapeHtml(moneyWhole(detail.out))} out${invested ? ` · ${escapeHtml(moneyWhole(invested))} invested` : ""}</span>
      </span>
      <span class="cf-summary-net ${detail.net < 0 ? "cf-net-down" : "cf-net-up"}">${escapeHtml(moneyWhole(detail.net))} kept${invested ? `<span class="cf-summary-plus" title="The money invested is still yours, so it is part of what you kept">+ ${escapeHtml(moneyWhole(invested))}</span>` : ""} <span aria-hidden="true">×</span></span>
    </button>`;
}

/** One group row: a name, a share, and the way into its charges. */
function groupRow(group, total, side, { open, openHtml, rowsById }) {
  const pct = total > 0 ? (group.amount / total) * 100 : 0;
  const tone = side === IN ? "cf-in" : side === INVESTED ? "cf-invested" : "cf-out";
  // A group that came back as a repayment reads as a negative: the money left
  // and then came back, and showing it net is the point.
  const amount = Number(group.amount) || 0;
  return `
    <div class="cf-group${open ? " open" : ""}" data-cf-group-wrap>
      <button type="button" class="cf-group-row" data-cf-group="${escapeHtml(group.name)}" data-cf-side="${side}" aria-expanded="${open ? "true" : "false"}">
        <span class="cf-group-name">${escapeHtml(group.name)}</span>
        <span class="cf-group-pct">${Math.round(pct)}%</span>
        <span class="cf-group-amount ${tone}">${escapeHtml(moneyWhole(amount))}</span>
        <span aria-hidden="true" class="cf-group-more">›</span>
      </button>
      <div class="cf-group-body" ${open ? "" : "hidden"}>${open ? openHtml : ""}</div>
    </div>`;
}

/**
 * The month's detail: where the money came from, and the biggest places it went.
 *
 * @param {object} ctx
 * @param {object} ctx.detail  model.selectedDetail
 * @param {string|null} ctx.openGroup  the group expanded, if any
 * @param {string} [ctx.openHtml]  its transaction list
 */
export function monthDetailHtml({ detail, openGroup = null, openHtml = "" }) {
  if (!detail) return "";
  const groupHtml = (groups, total, side) =>
    groups.length
      ? groups
          .map((group) =>
            groupRow(group, total, side, {
              open: openGroup === group.name,
              openHtml,
            }),
          )
          .join("")
      : `<p class="caption cf-empty">Nothing on this side this month.</p>`;
  return `
    <section class="cf-detail" aria-labelledby="cf-detail-title">
      <div class="cf-detail-head">
        <h3 id="cf-detail-title">${escapeHtml(detail.label)}</h3>
        <button type="button" class="ghost compact" data-cf-month-close>Close</button>
      </div>
      ${monthSummaryHtml(detail)}
      ${detail.refundIn > 0 ? `<p class="caption cf-refund-note">${escapeHtml(moneyWhole(detail.refundIn))} of the money in was a refund, not new income.</p>` : ""}
      ${detail.repaidOut > 0 ? `<p class="caption cf-repayment-note">${escapeHtml(moneyWhole(detail.repaidOut))} of the money out came back as a repayment, so it is off the total rather than in it.</p>` : ""}

      <p class="section-label">Where it came from</p>
      ${groupHtml(detail.inSources, detail.in, IN)}

      <p class="section-label">Where it went</p>
      ${groupHtml(detail.outCategories, detail.out, OUT)}

      ${
        (detail.investedGroups || []).length
          ? `<p class="section-label">Invested</p>
      ${groupHtml(detail.investedGroups, detail.invested, INVESTED)}
      <p class="caption cf-invested-note">Money moved into a brokerage. It is still yours, so it counts as kept.</p>`
          : ""
      }
    </section>`;
}

/**
 * The balance-over-time lines, one per bank account.
 *
 * The balances come from the statements' own Balance column, not from adding
 * the transactions up: the bank's number already covers everything on the
 * statement, and recomputing it would drift from what the statement says.
 */
export function balanceChartHtml(series) {
  if (!series?.length) return "";
  const months = [...new Set(series.flatMap((line) => line.points.map((point) => point.month)))].sort();
  if (!months.length) return "";
  return `
    <section class="cf-balances" aria-labelledby="cf-balance-title">
      <div class="cf-balance-head">
        <h3 id="cf-balance-title">Balance over time</h3>
        <p class="caption">Month-end balance, as each statement reports it.</p>
      </div>
      <div id="cf-balance-chart" class="cf-balance-chart"></div>
      <ul class="cf-balance-key">
        ${series
          .map(
            (line, index) => `
          <li>
            <span class="cf-balance-dot" style="background:${escapeHtml(cardColor(line.name, index))}"></span>
            <span class="cf-balance-name">${escapeHtml(line.name)}</span>
            <span class="cf-balance-last">${escapeHtml(moneyExact(line.points[line.points.length - 1].balance))}</span>
          </li>`,
          )
          .join("")}
      </ul>
    </section>`;
}

/** The empty state: cash flow needs an account, not just a card. */
export function emptyStateHtml() {
  return `
    <div class="cf-empty-state">
      <h2>Cash flow needs a bank account</h2>
      <p>Cash flow compares what came in with what went out. A credit card statement only shows where money went, so there is nothing to compare it with.</p>
      <p>Add a checking or savings statement — the CSV your bank exports with a running balance — and this view fills in.</p>
      <button type="button" class="primary" data-go-statements>Add a bank statement</button>
    </div>`;
}

/* ---------- the SVG lines ---------- */

function el(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

/**
 * Pure geometry for the balance lines, so it can be tested without a DOM.
 *
 * One row per account, a point per month, and a shared y-scale across accounts
 * so the lines are comparable. A month with no statement for an account is a
 * gap, not a straight line through it.
 */
export function balanceGeometry(series, { width = 640 } = {}) {
  const months = [...new Set((series || []).flatMap((line) => line.points.map((point) => point.month)))].sort();
  const all = (series || []).flatMap((line) => line.points.map((point) => point.balance));
  const rawMin = all.length ? Math.min(...all) : 0;
  const rawMax = all.length ? Math.max(...all) : 1;
  const rawSpan = rawMax - rawMin || Math.abs(rawMax) || 1;
  // Round the axis outwards to a step a person reads: $0, $5k, $10k rather than
  // $2.8k and $29k. A balance line is read at a glance, and odd ticks make that
  // harder than the line itself does.
  const step = niceStep(rawSpan);
  const top = Math.ceil((rawMax + rawSpan * 0.08) / step) * step;
  const bottom = Math.max(0, Math.floor((rawMin - rawSpan * 0.08) / step) * step);
  const range = top - bottom || step;
  const labelW = 0;
  const box = { left: labelW + 44, right: 12, top: 12, bottom: 26 };
  const plotW = Math.max(40, width - box.left - box.right);
  const plotH = 132;
  const x = (index) => box.left + (months.length === 1 ? plotW / 2 : (index / (months.length - 1)) * plotW);
  const y = (value) => box.top + ((top - value) / range) * plotH;

  const rows = (series || []).map((line, index) => {
    const byMonth = new Map(line.points.map((point) => [point.month, point.balance]));
    // A run is a stretch of consecutive calendar months that the account has a
    // statement for. A month with no statement breaks the line, so a gap shows
    // as a gap rather than a straight line drawn through it.
    const runs = [];
    let current = [];
    months.forEach((month, i) => {
      if (byMonth.has(month)) {
        const previous = current[current.length - 1];
        const expected = previous ? nextMonth(previous.month) : null;
        if (previous && expected !== month) {
          runs.push(current);
          current = [];
        }
        current.push({ x: x(i), y: y(byMonth.get(month)), month, balance: byMonth.get(month) });
      } else {
        if (current.length) runs.push(current);
        current = [];
      }
    });
    if (current.length) runs.push(current);
    return {
      name: line.name,
      color: cardColor(line.name, index),
      runs,
      points: months
        .filter((month) => byMonth.has(month))
        .map((month) => ({ month, balance: byMonth.get(month) })),
    };
  });

  return {
    width,
    height: box.top + plotH + box.bottom,
    plotLeft: box.left,
    plotRight: box.left + plotW,
    plotTop: box.top,
    plotBottom: box.top + plotH,
    months,
    ticks: [bottom, bottom + range / 2, top].map((value) => ({ value, y: y(value) })),
    rows,
  };
}

/** Draw the balance lines into a host. */
export function mountBalanceChart(host, series) {
  if (!host) return;
  host.innerHTML = "";
  if (!series?.length) return;
  const width = Math.max(300, Math.round(host.clientWidth || host.parentElement?.clientWidth || 320));
  const geo = balanceGeometry(series, { width });
  const svg = el("svg", {
    viewBox: `0 0 ${geo.width} ${geo.height}`,
    width: "100%",
    height: geo.height,
    role: "img",
    "aria-label": `Balance over time for ${series.map((line) => line.name).join(", ")}`,
  });

  for (const tick of geo.ticks) {
    svg.appendChild(
      el("line", {
        x1: geo.plotLeft,
        x2: geo.plotRight,
        y1: tick.y,
        y2: tick.y,
        stroke: "var(--chart-grid)",
        "stroke-width": 1,
      }),
    );
    const label = el("text", {
      x: geo.plotLeft - 6,
      y: tick.y + 3,
      fill: "var(--chart-tick)",
      "font-size": 9,
      "text-anchor": "end",
    });
    label.textContent = compactMoneyLabel(tick.value);
    svg.appendChild(label);
  }

  geo.months.forEach((month, index) => {
    const showEvery = geo.months.length > 6 ? Math.ceil(geo.months.length / 6) : 1;
    if (index % showEvery && index !== geo.months.length - 1) return;
    const x = geo.months.length === 1 ? (geo.plotLeft + geo.plotRight) / 2 : geo.plotLeft + (index / (geo.months.length - 1)) * (geo.plotRight - geo.plotLeft);
    const label = el("text", {
      x,
      y: geo.height - 8,
      fill: "var(--chart-tick)",
      "font-size": 9,
      "text-anchor": "middle",
    });
    label.textContent = monthShortLabel(month);
    svg.appendChild(label);
  });

  for (const row of geo.rows) {
    for (const run of row.runs) {
      if (run.length === 1) {
        svg.appendChild(el("circle", { cx: run[0].x, cy: run[0].y, r: 2.6, fill: row.color }));
        continue;
      }
      svg.appendChild(
        el("polyline", {
          points: run.map((point) => `${point.x},${point.y}`).join(" "),
          fill: "none",
          stroke: row.color,
          "stroke-width": 2,
          "stroke-linejoin": "round",
          "stroke-linecap": "round",
        }),
      );
    }
    for (const run of row.runs) {
      for (const point of run) {
        const dot = el("circle", {
          cx: point.x,
          cy: point.y,
          r: 3,
          fill: row.color,
          tabindex: 0,
          role: "img",
          "aria-label": `${row.name} ${monthShortLabel(point.month)} ${moneyExact(point.balance)}`,
        });
        const title = el("title", {});
        title.textContent = `${row.name} · ${monthShortLabel(point.month)} · ${moneyExact(point.balance)}`;
        dot.appendChild(title);
        svg.appendChild(dot);
      }
    }
  }

  host.appendChild(svg);
}

/** A round axis step: 1, 2 or 5 times a power of ten, near a twelfth of the span. */
function niceStep(span) {
  const rough = Math.max(span / 4, 1);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const scaled = rough / magnitude;
  const nice = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return nice * magnitude;
}

/** The calendar month after this one, so a gap can be spotted by name. */
function nextMonth(ym) {
  const [year, month] = String(ym).split("-").map(Number);
  const next = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return `${nextYear}-${String(next).padStart(2, "0")}`;
}

function compactMoneyLabel(value) {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (abs >= 1000000) return `${sign}$${(abs / 1000000).toFixed(1)}m`;
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(abs >= 10000 ? 0 : 1)}k`;
  return `${sign}$${Math.round(abs)}`;
}

function monthShortLabel(ym) {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return names[Number(String(ym).split("-")[1]) - 1] || String(ym);
}
