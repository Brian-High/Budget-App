/** Spend analyzer: month selector, selected-month summary, Category/Merchant breakdown.
 *
 * Pure markup plus binding. The caller supplies the transaction-list markup for
 * an expanded month or row, so the drill-down reuses the shared transaction list
 * and the existing transactionsFor* helpers.
 */

import { monthName, rowsForBreakdownRow, rowsForMonth, shortMonth, BAR_HEADROOM } from "./spend_analyzer.js";
import { escapeHtml } from "./tx_list.js";

export function moneyWhole(n) {
  const value = Number(n) || 0;
  const abs = Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 0 });
  // A credit reads "−$500", never "$-500".
  return value < 0 ? `−$${abs}` : `$${abs}`;
}

/** Depth of a proportional bar: strongest for the largest row, lighter below. */
export function barTone(rank, total) {
  if (total <= 1) return 1;
  return 1 - Math.min(rank, total - 1) * (0.55 / Math.max(total - 1, 1));
}

function monthChartHtml(model) {
  if (!model.months.length) return "";
  const yearLabel = model.hasYearChoice
    ? `<button type="button" class="sa-year" data-sa-year aria-label="Show spending for an earlier year">${model.year} <span aria-hidden="true">→</span></button>`
    : `<span class="sa-year static">${model.year}</span>`;
  return `
    <div class="sa-chart-head">${yearLabel}<span class="sa-chart-caption">Monthly spend</span></div>
    <div class="sa-plot">
      ${averageLineHtml(model)}
      <div class="sa-months" role="tablist" aria-label="Months in ${model.year}">
        ${model.months
          .map(
            (bar) => `
          <button
            type="button"
            class="sa-month${bar.selected ? " selected" : ""}"
            data-sa-month="${bar.month}"
            role="tab"
            aria-selected="${bar.selected ? "true" : "false"}"
            aria-label="${escapeHtml(bar.label)}: ${escapeHtml(moneyWhole(bar.total))}, ${bar.count} transactions"
          >
            <span class="sa-month-track">
              <span class="sa-month-bar" style="height:${bar.heightPct.toFixed(1)}%"></span>
            </span>
            <span class="sa-month-label">${escapeHtml(bar.short)}</span>
          </button>`,
          )
          .join("")}
      </div>
    </div>`;
}

/**
 * Dashed average line across the month chart, drawn in the plot area only
 * (the month labels sit below it, so the pill can never collide with the line).
 * The label is parked on the right, where the tallest bars are least likely to
 * be, and the whole line is a text alternative for the value.
 */
/**
 * Where the average line sits on the bars' own scale, as a percentage of the
 * bar track. A bar of height h% rises h% of the track above the track's bottom
 * edge, so the line must use exactly that scale — not the chart container's,
 * which also contains the month-label row.
 */
export function averageLinePct(model) {
  const avg = model?.average;
  if (!avg || !avg.count) return null;
  const peak = (model.months || []).reduce((max, bar) => Math.max(max, Number(bar.total) || 0), 0);
  if (peak <= 0) return null;
  const scale = peak / BAR_HEADROOM;
  return Math.min(100, Math.max(0, (avg.average / scale) * 100));
}

function averageLineHtml(model) {
  const avg = model.average;
  const pct = averageLinePct(model);
  if (pct == null) return "";
  const excluded = avg.excluded.length
    ? `, excluding the partial ${avg.excluded.map(shortMonth).join(", ")}`
    : "";
  const title = `Average of ${avg.count} ${avg.count === 1 ? "month" : "months"}${excluded}`;
  return `
    <div class="sa-avg" style="--sa-avg-pct:${pct.toFixed(2)}" title="${escapeHtml(title)}" aria-hidden="true">
      <span class="sa-avg-line"></span>
      <span class="sa-avg-label">Avg ${escapeHtml(moneyWhole(avg.average))}${avg.excluded.length ? "*" : ""}</span>
    </div>
    <span class="sr-only">Average monthly spend ${escapeHtml(moneyWhole(avg.average))}.</span>`;
}

/**
 * The single short caveat for the asterisk. The number itself is already on the
 * chart's line label, so this only explains what was left out.
 */
export function averageFootnoteText(model) {
  const avg = model?.average;
  const parts = [];
  if (avg && avg.count && avg.excluded.length) {
    const which = avg.excluded.map(shortMonth).join(", ");
    parts.push(
      `* ${which} isn't over yet, so the average uses the ${avg.count} full ${avg.count === 1 ? "month" : "months"}.`,
    );
  }
  return parts.join(" ");
}

function averageFootnoteHtml(model) {
  const text = averageFootnoteText(model);
  return text ? `<p class="caption sa-avg-note">${escapeHtml(text)}</p>` : "";
}

function summaryHtml(model, monthOpen) {
  if (!model.selected) return "";
  return `
    <button
      type="button"
      class="sa-summary${monthOpen ? " open" : ""}"
      data-sa-month-total
      aria-expanded="${monthOpen ? "true" : "false"}"
    >
      <span class="sa-summary-text">
        <span class="sa-summary-month">${escapeHtml(monthName(model.selected))}</span>
        <span class="sa-summary-count">${model.monthCount.toLocaleString("en-US")} ${model.monthCount === 1 ? "transaction" : "transactions"}</span>
      </span>
      <span class="sa-summary-total">${escapeHtml(moneyWhole(model.monthTotal))} <span aria-hidden="true">›</span></span>
    </button>`;
}

function tabsHtml(model) {
  const tab = (key, label) =>
    `<button type="button" class="sa-tab${model.tab === key ? " active" : ""}" data-sa-tab="${key}" role="tab" aria-selected="${model.tab === key ? "true" : "false"}">${label}</button>`;
  return `
    <div class="sa-tabs" role="tablist" aria-label="Breakdown by">
      ${tab("category", "Category")}
      ${tab("merchant", "Merchant")}
    </div>`;
}

function rowHtml(row, model, { openName, openHtml }) {
  const open = openName === row.name;
  const tone = barTone(row.rank, model.breakdown.length);
  // A category that nets to a credit has no share of spending, so it gets no
  // percentage and no bar — just the amount, marked as a credit.
  const credit = Boolean(row.credit);
  return `
    <div class="sa-row-block${open ? " open" : ""}${credit ? " sa-row-credit" : ""}" role="listitem">
      <button
        type="button"
        class="sa-row"
        data-sa-row="${escapeHtml(row.name)}"
        aria-expanded="${open ? "true" : "false"}"
        aria-controls="sa-expand-${row.rank}"
      >
        <span class="sa-row-main">
          <span class="sa-row-name">${escapeHtml(row.name)}</span>
          ${
            credit
              ? `<span class="sa-row-pct" aria-label="Not a share of spending">—</span>`
              : `<span class="sa-row-pct">${escapeHtml(row.pctLabel)}</span>
          <span class="sa-row-bar" aria-hidden="true">
            <span class="sa-row-fill" style="width:${Math.max(2, row.pct).toFixed(1)}%;opacity:${tone.toFixed(2)}"></span>
          </span>`
          }
        </span>
        <span class="sa-row-amount">${escapeHtml(moneyWhole(row.amount))}${
          credit ? ` <span class="sa-credit-word">credit</span>` : ""
        } <span aria-hidden="true">›</span></span>
      </button>
      <div class="tx-expand${open ? " open" : ""}" id="sa-expand-${row.rank}" ${open ? "" : "hidden"}>
        <div class="tx-expand-inner">${open ? openHtml : ""}</div>
      </div>
    </div>`;
}

/** The merchant-wide action offered under a Merchant row. */
function merchantActionHtml(model, name) {
  if (model.tab !== "merchant") return "";
  return `<button type="button" class="ghost compact sa-merchant-edit" data-sa-merchant="${escapeHtml(name)}">Recategorize all from this merchant</button>`;
}

function breakdownHtml(model, drill) {
  if (!model.breakdown.length) {
    const noun = model.tab === "merchant" ? "merchants" : "categories";
    return `<p class="caption sa-empty">No ${noun} in this month.</p>`;
  }
  // Every category with spending in the month is listed. A month rarely has
  // more than a dozen, and a row that is cut is a category the visitor cannot
  // see or reach, so there is no "show more" here.
  const rows = model.breakdown
    .map((row) =>
      rowHtml(row, model, {
        openName: drill.rowName,
        // The merchant-wide action sits above the charges it would cover.
        openHtml: `${merchantActionHtml(model, row.name)}${drill.rowHtml}`,
      }),
    )
    .join("");
  return `<div class="sa-rows" role="list">${rows}</div>`;
}

/**
 * Analyzer markup.
 *
 * @param {object} ctx
 * @param {object} ctx.model       buildSpendAnalyzerModel() output
 * @param {string} [ctx.subtitle]  caption under the heading
 * @param {boolean} [ctx.monthOpen] selected-month transactions are expanded
 * @param {string} [ctx.monthTxHtml] transaction list for the selected month
 * @param {string} [ctx.rowName]   breakdown row currently expanded
 * @param {string} [ctx.rowTxHtml] transaction list for that row
 * @param {string} [ctx.afterHtml] extra content below the breakdown
 */
export function spendAnalyzerHtml(ctx) {
  const { model, monthOpen = false } = ctx;
  return `
    <section class="spend-analyzer" aria-labelledby="sa-title">
      <div class="sa-head">
        <h2 class="sa-title" id="sa-title">Spend analyzer</h2>
        ${ctx.subtitle ? `<p class="caption sa-sub">${escapeHtml(ctx.subtitle)}</p>` : ""}
      </div>
      ${monthChartHtml(model)}
      ${averageFootnoteHtml(model)}
      ${summaryHtml(model, monthOpen)}
      <div class="sa-month-tx">${monthOpen ? ctx.monthTxHtml || "" : ""}</div>
      <div class="sa-divider" role="presentation"></div>
      <h3 class="sa-breakdown-title">Breakdown</h3>
      ${tabsHtml(model)}
      ${breakdownHtml(model, { rowName: ctx.rowName, rowHtml: ctx.rowTxHtml || "" })}
      ${ctx.afterHtml || ""}
    </section>`;
}

/** Wire month bars, the summary, tabs, rows and "show all". */
export function bindSpendAnalyzer(root, handlers) {
  if (!root) return;
  root.querySelectorAll("[data-sa-month]").forEach((btn) => {
    btn.onclick = () => handlers.onMonth(btn.dataset.saMonth);
  });
  const year = root.querySelector("[data-sa-year]");
  if (year && handlers.onYear) year.onclick = () => handlers.onYear();
  const total = root.querySelector("[data-sa-month-total]");
  if (total) total.onclick = () => handlers.onMonthTotal();
  root.querySelectorAll("[data-sa-tab]").forEach((btn) => {
    btn.onclick = () => handlers.onTab(btn.dataset.saTab);
  });
  root.querySelectorAll("[data-sa-row]").forEach((btn) => {
    btn.onclick = () => handlers.onRow(btn.dataset.saRow);
  });
  root.querySelectorAll("[data-sa-merchant]").forEach((btn) => {
    if (handlers.onMerchant) btn.onclick = () => handlers.onMerchant(btn.dataset.saMerchant);
  });
}

/** Transactions behind the month summary or one breakdown row. */
export function analyzerTxRows({ model, rows, tab, name }) {
  if (!name) return rowsForMonth(rows, model.selected);
  const foldInto = model.foldInto?.length ? new Set(model.foldInto) : null;
  return rowsForBreakdownRow(rows, model.selected, tab, name, foldInto);
}
