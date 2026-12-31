/** The controls a visitor uses to disagree with the numbers.
 *
 * One sheet, opened by tapping a charge, is the whole vocabulary: change this
 * charge, change every charge from this merchant, or mark it not spending.
 * Everything else here is a list of what has already been changed, so nothing
 * is a one-way door.
 */

import { escapeHtml, moneyExact } from "./tx_list.js";
import { merchantName, merchantKey, NOT_SPENDING } from "./decisions.js";
import { paymentSummary } from "./payments.js";
import { colorForCategory } from "./plot_categories.js";
import { formatTxDate } from "./drilldown.js";

/** Categories offered in the sheet: the built-in ones, then anything the
 * visitor's own statements use, so a rename or a new category is reachable. */
export function sheetCategories(known, decisions, current) {
  const seen = new Set();
  const out = [];
  const push = (name) => {
    const label = String(name || "").trim();
    if (!label || seen.has(label)) return;
    seen.add(label);
    out.push(label);
  };
  for (const name of known || []) push(name);
  for (const name of Object.values(decisions?.category || {})) push(name);
  push(current);
  return out;
}

/**
 * A category's colour swatch.
 *
 * ``index`` is the category's position in the list being drawn. A built-in
 * category has its own colour; one the visitor invented falls back through the
 * series ramp by position, so two of them are not both the same green.
 */
function swatch(decisions, category, index = 0) {
  return `<span class="sheet-swatch" style="background:${escapeHtml(colorForCategory(decisions, category, index))}"></span>`;
}

/**
 * The change sheet for one charge.
 *
 * ``row`` is the transaction as the lists show it; ``merchant`` is the name the
 * merchant-wide line reads as.
 */
export function editSheetHtml({
  row,
  categories,
  decisions,
  current,
  hidden,
  note,
  merchantCount,
  scopeToMerchant,
}) {
  const amount = Number(row.amount);
  const credit = amount < 0;
  const merchant = merchantName(row.description);
  const countLine =
    merchantCount > 1
      ? `${merchantCount} charges from this merchant`
      : "Only charge from this merchant so far";
  return `
  <div class="sheet-backdrop" data-sheet-close></div>
  <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
    <div class="sheet-grip" aria-hidden="true"></div>
    <div class="sheet-head">
      <div class="sheet-who">
        <h3 id="sheet-title">${escapeHtml(row.description || "This charge")}</h3>
        <p class="sheet-sub">${escapeHtml(formatTxDate(row.date || row.transaction_date))}${
          row.card ? ` · ${escapeHtml(row.card)}` : ""
        }</p>
      </div>
      <span class="sheet-amount">${escapeHtml(moneyExact(row.amount))}</span>
    </div>
    ${credit ? `<p class="sheet-credit">This is a credit. It reduces the month it landed in.</p>` : ""}

    <p class="section-label">Category</p>
    <div class="cat-list" role="listbox" aria-label="Category">
      ${categories
        .map(
          (name, index) => `
        <button type="button" class="cat-opt${name === current ? " current" : ""}${
          name === row.picked ? " picked" : ""
        }" data-pick-category="${escapeHtml(name)}" role="option" aria-selected="${
          name === row.picked ? "true" : "false"
        }">
          <span class="cat-opt-name">${swatch(decisions, name, index)}${escapeHtml(name)}${
            name === current ? `<span class="cat-now">now</span>` : ""
          }</span>
          <span class="cat-tick" aria-hidden="true">✓</span>
        </button>`,
        )
        .join("")}
      <button type="button" class="cat-opt cat-new" data-new-category>
        <span class="cat-opt-name">＋ New category…</span>
      </button>
    </div>
    <div class="cat-new-row hidden" data-new-category-row>
      <input type="text" data-new-category-input maxlength="40" placeholder="Category name" aria-label="New category name">
      <button type="button" class="secondary compact" data-new-category-save>Add</button>
    </div>

    <label class="scope">
      <input type="checkbox" data-scope-merchant ${scopeToMerchant ? "checked" : ""}>
      <span>
        <strong data-scope-label>Use this category for every charge from ${escapeHtml(merchant)}</strong>
        <span class="caption">${escapeHtml(countLine)}. Also applies to charges in future uploads.</span>
      </span>
    </label>

    <p class="section-label">Note <span class="section-optional">optional</span></p>
    <input class="note-input" type="text" data-note-input maxlength="280"
      value="${escapeHtml(note || "")}"
      placeholder="e.g. split with Sam, reimbursed later" aria-label="Note on this charge">

    <div class="sheet-actions">
      <button type="button" class="not-spending" data-toggle-hidden>${hidden ? "Count it again" : "Not spending"}</button>
      <button type="button" class="primary" data-sheet-done>Done</button>
    </div>
  </section>`;
}

/** The list behind the "N not spending" counter. */
export function hiddenListHtml({ entries: entriesAll, hiddenCategories, decisions }) {
  const charges = (entriesAll || []).filter((entry) => entry.kind === "charge");
  const merchants = (entriesAll || []).filter((entry) => entry.kind === "merchant");
  const categories = hiddenCategories || [];
  const nothing = !charges.length && !merchants.length && !categories.length;
  const row = (entry, kind) => `
        <div class="hidden-item">
          <span class="hidden-what">${escapeHtml(entry.label)}</span>
          <span class="hidden-why">${escapeHtml(entry.detail)}</span>
          <span class="hidden-actions">
            ${
              kind === "tx"
                ? `<button type="button" class="ghost compact" data-tx-edit="${escapeHtml(entry.key)}" aria-label="Change ${escapeHtml(entry.label)}">Change</button>`
                : ""
            }
            <button type="button" class="restore" data-restore="${escapeHtml(entry.key)}" data-restore-kind="${escapeHtml(kind)}">Count again</button>
          </span>
        </div>`;
  return `
  <div class="sheet-backdrop" data-sheet-close></div>
  <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="hidden-title">
    <div class="sheet-grip" aria-hidden="true"></div>
    <div class="sheet-head">
      <h3 id="hidden-title">Not spending</h3>
      <button type="button" class="ghost compact" data-sheet-close>Done</button>
    </div>
    <p class="caption">Left out of totals, averages and charts. They still appear in transaction lists, marked “not spending”, so nothing disappears without a trace.</p>
    ${
      nothing
        ? `<p class="sheet-empty">Nothing is left out right now. Open a charge and choose <strong>Not spending</strong> to keep a payment or transfer out of your totals.</p>`
        : ""
    }
    ${charges.length ? `<p class="section-label">Charges</p>${charges.map((e) => row(e, e.decisionKind)).join("")}` : ""}
    ${merchants.length ? `<p class="section-label">Every charge from a merchant</p>${merchants.map((e) => row(e, "merchant")).join("")}` : ""}
    ${categories.length ? `<p class="section-label">Categories</p>${categories.map((e) => row(e, "merchant")).join("")}` : ""}
  </section>`;
}

/** One line per decision, plus the category names. */
export function changesListHtml({ rows, categories, decisions }) {
  const body = rows.length
    ? rows
        .map((row) => {
          const what = row.kind === "category"
            ? `${escapeHtml(row.key)} is shown as ${escapeHtml(row.category)}`
            : row.kind === "merchant"
              ? `${escapeHtml(merchantName(row.key))} → ${row.hidden ? "not spending" : escapeHtml(row.category)}`
              : `${escapeHtml(row.snapshot?.date || "A charge")} · ${escapeHtml(
                  row.snapshot?.description || "charge",
                )}${row.snapshot?.amount ? ` · $${escapeHtml(row.snapshot.amount)}` : ""} → ${
                  row.hidden ? "not spending" : escapeHtml(row.category)
                }`;
          const why =
            row.kind === "merchant"
              ? "Every charge from this merchant"
              : row.kind === "category"
                ? "Everywhere this category is shown"
                : row.note
                  ? `Note: ${escapeHtml(row.note)}`
                  : "Just this one charge";
          return `
        <div class="rule-row">
          <div>
            <div class="what">${what}</div>
            <div class="why">${why}</div>
          </div>
          <button type="button" class="ghost compact" data-remove-decision="${escapeHtml(
            row.key,
          )}" data-remove-kind="${escapeHtml(row.kind)}">Remove</button>
        </div>`;
        })
        .join("")
    : `<p class="sheet-empty">Nothing changed yet. Open any charge with the ⋯ button and pick a category, or choose <strong>Not spending</strong> to keep a payment out of your totals.</p>`;

  return `
  <div class="sheet-backdrop" data-sheet-close></div>
  <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="changes-title">
    <div class="sheet-grip" aria-hidden="true"></div>
    <div class="sheet-head">
      <h3 id="changes-title">Your changes</h3>
      <button type="button" class="ghost compact" data-sheet-close>Done</button>
    </div>
    <p class="caption">Everything you renamed, hid or noted. Remove a line and the original comes back.</p>
    ${body}

    <p class="section-label">Categories</p>
    <div class="cat-chips">
      ${categories
        .map(
          (name) => `
        <button type="button" class="cat-chip" data-rename-category="${escapeHtml(name)}">
          ${swatch(decisions, name)}${escapeHtml(name)}
        </button>`,
        )
        .join("")}
      <button type="button" class="cat-chip cat-chip-new" data-new-category>＋ New</button>
    </div>
    <div class="rename-row hidden" data-rename-row>
      <input type="text" data-rename-input maxlength="40" aria-label="Category name">
      <button type="button" class="secondary compact" data-rename-save>Rename</button>
    </div>

    <p class="section-label">Keep a copy</p>
    <p class="caption">A small file with your changes only — no statement data. Load it on another browser to pick up where you left off.</p>
    <div class="sheet-actions">
      <button type="button" class="secondary compact" data-download-decisions>Download changes</button>
      <button type="button" class="secondary compact" data-restore-decisions>Load a file…</button>
      <input type="file" accept=".json,application/json" class="hidden" data-restore-input>
    </div>
  </section>`;
}

/** The offer to keep payments out of the totals, instead of doing it silently. */
export function paymentsPromptHtml({ entries }) {
  if (!entries.length) return "";
  const total = entries.reduce((sum, entry) => sum + Math.abs(entry.total), 0);
  const totalText = total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const list = entries
    .map(
      (entry) => `
      <label class="pay-row">
        <input type="checkbox" data-pay-pick="${escapeHtml(entry.key)}" checked>
        <span class="pay-what">
          <strong>${escapeHtml(entry.description)}</strong>
          <span class="caption">${escapeHtml(paymentSummary(entry))}</span>
        </span>
      </label>`,
    )
    .join("");
  return `
    <section class="pay-prompt" aria-labelledby="pay-title">
      <h3 id="pay-title">Keep card payments out of your totals?</h3>
      <p class="caption">Paying your card is not new spending. These look like payments or transfers, so they can be left out — you can put any of them back later.</p>
      ${list}
      <div class="pay-actions">
        <button type="button" class="primary compact" data-pay-hide>Keep ${entries.length === 1 ? "it" : "them"} out · $${escapeHtml(totalText)}</button>
        <button type="button" class="ghost compact" data-pay-dismiss>Leave as they are</button>
      </div>
    </section>`;
}

/** The toast after a change, with one-tap undo. */
export function toastHtml(message) {
  if (!message) return "";
  return `
    <div class="toast" role="status">
      <span>${escapeHtml(message)}</span>
      <button type="button" data-undo>Undo</button>
    </div>`;
}
