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

export function transactionSummary(rows) {
  const count = rows.length;
  const noun = count === 1 ? "transaction" : "transactions";
  return `${count.toLocaleString("en-US")} ${noun} · ${moneyExact(sumAmounts(rows))}`;
}

export function transactionListHtml({
  rows,
  sort = "date",
  shown = TX_PAGE_SIZE,
  showCategory = false,
  heading = "",
  actionsHtml = "",
  listId = "tx-list",
} = {}) {
  const ordered = sortTransactions(rows, sort);
  const visible = ordered.slice(0, shown);
  const remaining = Math.max(0, ordered.length - visible.length);
  const sortDate = sort !== "amount";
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
      <div class="tx-rows" role="list">
        ${visible
          .map((row) => {
            const date = formatTxDate(row.date || row.transaction_date);
            const desc = row.description || "—";
            const card = row.card || "";
            return `<div class="tx-row" role="listitem">
              <span class="tx-date">${escapeHtml(date)}</span>
              <span class="tx-desc" title="${escapeHtml(desc)}">${escapeHtml(desc)}</span>
              <span class="tx-meta">
                ${card ? `<span class="tx-card">${escapeHtml(card)}</span>` : ""}
                ${showCategory && row.category ? `<span class="tx-cat">${escapeHtml(row.category)}</span>` : ""}
              </span>
              <span class="tx-amount">${escapeHtml(moneyExact(row.amount))}</span>
            </div>`;
          })
          .join("")}
      </div>
      ${
        remaining
          ? `<button class="ghost compact tx-more" type="button" data-tx-more>Show more (${remaining.toLocaleString("en-US")} left)</button>`
          : ""
      }
    </div>`;
}
