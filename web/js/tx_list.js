/** Shared transaction list markup for chart drill-downs. */

import { formatTxDate, sortTransactions, sumAmounts } from "./drilldown.js";

export const TX_PAGE_SIZE = 40;

export function moneyExact(n) {
  const value = Number(n);
  const abs = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value < 0) return `−$${abs}`;
  return `$${abs}`;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** "12 transactions · $340.10 · 1 credit", with credits named separately. */
export function transactionSummary(rows) {
  const count = rows.length;
  const noun = count === 1 ? "transaction" : "transactions";
  const credits = rows.filter((row) => Number(row.amount) < 0).length;
  const creditNote =
    credits > 0 ? ` · ${credits} ${credits === 1 ? "credit" : "credits"}` : "";
  return `${count.toLocaleString("en-US")} ${noun} · ${moneyExact(sumAmounts(rows))}${creditNote}`;
}

function noteHtml(row) {
  const note = String(row?.note || "").trim();
  if (!note) return "";
  return `<span class="tx-note" title="${escapeHtml(note)}">${escapeHtml(note)}</span>`;
}

/**
 * One row. ``editable`` adds the control that opens the change sheet.
 *
 * When it is set the whole row is also a button, so on a phone the row itself
 * is the target and the ⋯ is a visible hint rather than the only way in. The
 * row is a ``div`` with a role and a tabindex instead of a ``<button>`` so the
 * nested ⋯ button stays valid markup.
 */
function rowHtml(row, { showCategory, editable }) {
  const date = formatTxDate(row.date || row.transaction_date);
  const desc = row.description || "—";
  const card = row.card || "";
  const amount = Number(row.amount);
  const credit = amount < 0;
  const category = row.category ? String(row.category) : "";
  // A charge in a switched-off category stays listed and stays editable; it is
  // only dimmed and labelled, so nothing vanishes without explanation.
  const off = Boolean(row.categoryOff);
  // Money someone paid back: a negative line under the category it repays, so
  // the net is clear beside the bill it came off.
  const repayment = Boolean(row.repaymentFor);
  const id = escapeHtml(row.tx_id || "");
  const label = `Change ${desc} ${moneyExact(row.amount)}`;
  const openAttrs = editable
    ? ` data-tx-open="${id}" role="button" tabindex="0" aria-label="${escapeHtml(label)}"`
    : ` role="listitem"`;
  return `<div class="tx-row${credit ? " tx-credit" : ""}${off ? " tx-off" : ""}${repayment ? " tx-repayment" : ""}${editable ? " tx-editable" : ""}"${openAttrs}>
      <span class="tx-date">${escapeHtml(date)}</span>
      <span class="tx-desc" title="${escapeHtml(desc)}">${escapeHtml(desc)}</span>
      <span class="tx-meta">
        ${card ? `<span class="tx-card">${escapeHtml(card)}</span>` : ""}
        ${showCategory && category ? `<span class="tx-cat${row.decided ? " tx-cat-decided" : ""}">${escapeHtml(category)}</span>` : ""}
        ${repayment ? `<span class="tx-repayment-tag" title="Money back against ${escapeHtml(row.repaymentFor)}">repayment</span>` : credit ? `<span class="tx-credit-tag">credit</span>` : ""}
        ${off ? `<span class="tx-off-tag" title="This category is switched off, so the charge is not in the totals">category off</span>` : ""}
        ${noteHtml(row)}
      </span>
      <span class="tx-amount">${escapeHtml(moneyExact(row.amount))}</span>
      ${
        editable
          ? `<button class="tx-edit" type="button" data-tx-edit="${id}" aria-label="${escapeHtml(label)}">⋯</button>`
          : ""
      }
    </div>`;
}

export function transactionListHtml({
  rows,
  sort = "date",
  shown = TX_PAGE_SIZE,
  showCategory = false,
  heading = "",
  actionsHtml = "",
  listId = "tx-list",
  // Every charge is editable wherever it is shown. A caller has to opt out
  // explicitly, which makes a new view that forgets the flag the loud case.
  editable = true,
  hiddenCount = 0,
  hiddenNote = "",
} = {}) {
  const ordered = sortTransactions(rows, sort);
  const visible = ordered.slice(0, shown);
  const remaining = Math.max(0, ordered.length - visible.length);
  const sortDate = sort !== "amount";
  const hiddenLine =
    hiddenCount > 0
      ? `<p class="caption tx-hidden-note">${escapeHtml(
          hiddenNote || `${hiddenCount} not spending ${hiddenCount === 1 ? "charge is" : "charges are"} left out of these totals.`,
        )}</p>`
      : "";
  return `
    <div class="tx-panel" id="${escapeHtml(listId)}" data-tx-panel>
      <div class="tx-panel-head">
        <div>
          ${heading ? `<div class="tx-heading">${escapeHtml(heading)}</div>` : ""}
          <div class="tx-summary">${escapeHtml(transactionSummary(rows))}</div>
        </div>
        <div class="tx-panel-actions">
          <div class="seg" role="group" aria-label="Sort transactions">
            <button type="button" data-tx-sort="date" aria-pressed="${sortDate ? "true" : "false"}">Newest</button>
            <button type="button" data-tx-sort="amount" aria-pressed="${sortDate ? "false" : "true"}">Largest</button>
          </div>
          ${actionsHtml}
        </div>
      </div>
      ${hiddenLine}
      <div class="tx-rows" role="list">
        ${visible.map((row) => rowHtml(row, { showCategory, editable })).join("")}
      </div>
      ${
        remaining
          ? `<button class="ghost compact tx-more" type="button" data-tx-more>Show more (${remaining.toLocaleString("en-US")} left)</button>`
          : ""
      }
    </div>`;
}
