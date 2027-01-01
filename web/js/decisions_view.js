/** The controls a visitor uses to disagree with the numbers.
 *
 * One sheet, opened by tapping a charge, is the whole vocabulary: change this
 * charge, change every charge from this merchant, or mark it not spending.
 * Everything else here is a list of what has already been changed, so nothing
 * is a one-way door.
 */

import { escapeHtml, moneyExact } from "./tx_list.js";
import { merchantName, merchantKey, NOT_SPENDING } from "./decisions.js";
import { FLOW_LABELS, INCOME, INVESTING, REPAYMENT, TRANSFER } from "./flow.js";
import { colorForCategory } from "./plot_categories.js";
import { formatTxDate } from "./drilldown.js";
import { seriesWhen, seriesLine, ruleLabel, isWorthShowing, savedRuleId, repaymentLabel } from "./repeating.js";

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
 * The repeating-payment line in the edit sheet.
 *
 * Only shown when the charge belongs to a detected series. It is the middle
 * answer between "this charge" and "every charge from this merchant", and the
 * two are separate switches on purpose: a Venmo rent is one send out of two
 * dozen, so ticking the merchant box would be the wrong answer and the sheet
 * says which is which.
 */
export function seriesScopeHtml({ series, scopeToSeries = false, seriesRule = null, merchant = "" }) {
  if (!series) return "";
  const already = Boolean(seriesRule?.category);
  const now = already ? ` · now ${seriesRule.category}` : "";
  // An incoming series is money back, so the sentence says "repayment" rather
  // than offering to file it under a category of its own: there is nothing to
  // file, because it reduces a bill rather than being one.
  const incoming = series.direction === "in";
  const title = incoming
    ? "Use this for this repeating repayment"
    : "Use this category for this repeating payment";
  const alreadyRepays =
    incoming && seriesRule?.flow === "repayment" && seriesRule?.repaymentFor
      ? ` · now a repayment for ${seriesRule.repaymentFor}`
      : "";
  const tail = incoming
    ? " Every one of these is money back, not income."
    : `. Not the other ${merchant} charges.`;
  return `
    <label class="scope scope-series">
      <input type="checkbox" data-scope-series ${scopeToSeries ? "checked" : ""}>
      <span>
        <strong data-series-label>${escapeHtml(title)}</strong>
        <span class="caption">${escapeHtml(`${seriesWhen(series)}${now}${alreadyRepays}`)}${escapeHtml(tail)}</span>
      </span>
    </label>`;
}

/**
 * The "Repeating payments" list.
 *
 * One line per series: what it is, how much, when, how many, and where it is
 * filed now. Tapping a line opens the same category sheet on the series, so
 * there is one way to file a payment and one place to see what was filed.
 *
 * Deliberately short. A series is only listed when it is worth about $20 a
 * month, because a list of every subscription-sized guess is noise rather than
 * an answer — and the sheet still offers the series on the charge itself.
 * ``listSeries`` decides which ones qualify: every bill, and only the money
 * coming in that looks like a repayment.
 *
 * A suggestion is offered, never applied. The line says what it looks like —
 * "looks like half of Cash App" — and tapping it opens the sheet on the series
 * so the visitor can decide. Guessing wrong here would quietly change the
 * totals, which is the one thing the app must not do.
 */
export function repeatingListHtml({ series = [], decisions = null, open = false, suggestions = [] }) {
  const suggested = new Map((suggestions || []).map((entry) => [entry.series.id, entry]));
  const line = (entry) => {
    const ruleId = savedRuleId(decisions, entry);
    const rule = ruleId ? decisions.series[ruleId] : null;
    const filed =
      rule?.flow === "repayment" && rule.repaymentFor
        ? repaymentLabel(rule.repaymentFor)
        : rule?.category || "";
    const hint = suggested.get(entry.id);
    const suggestion = hint && !filed
      ? `<span class="repeating-hint">Looks like ${escapeHtml(shareLabel(hint.share))} of ${escapeHtml(
          hint.bill.payee,
        )}</span>`
      : "";
    return `
      <button type="button" class="repeating-row" data-series-open="${escapeHtml(entry.id)}">
        <span class="repeating-what">
          <span class="repeating-payee">${escapeHtml(seriesLine(entry))}</span>
          ${suggestion}
        </span>
        <span class="repeating-where${filed ? " filed" : ""}">${filed ? escapeHtml(filed) : "Not filed yet"}</span>
        <span class="repeating-more" aria-hidden="true">›</span>
      </button>`;
  };
  return `
    <div class="repeating${open ? " open" : ""}">
      <button type="button" class="repeating-head" data-repeating-toggle aria-expanded="${open ? "true" : "false"}">
        <span class="repeating-title">Repeating payments</span>
        <span class="repeating-count">${series.length ? `${series.length}` : ""}</span>
        <span class="repeating-chevron" aria-hidden="true">${open ? "Hide" : "See them"}</span>
      </button>
      ${
        open
          ? `${
              series.length
                ? `<div class="repeating-rows">${series.map(line).join("")}</div>
                   <p class="caption repeating-note">Tap one to give it a category. It is not every charge from that payee — just this payment.</p>`
                : `<p class="caption repeating-note">No repeating payments yet. Upload a few months of statements and a payment that comes back every month shows up here.</p>`
            }`
          : ""
      }
    </div>`;
}

/** "half", "a third", "all" — how much of a bill a repayment covers. */
export function shareLabel(share) {
  if (share === 1) return "all";
  if (share === 2) return "half";
  if (share === 3) return "a third";
  if (share === 4) return "a quarter";
  return `1/${share}`;
}

/**
 * The change sheet for one charge.
 *
 * ``row`` is the transaction as the lists show it; ``merchant`` is the name the
 * merchant-wide line reads as.
 */
/**
 * The flows a visitor can put a charge into by hand.
 *
 * Three for a charge: a transfer between the owner's own accounts, income, and
 * money moved into an investment. Spending is what a charge is unless something
 * says otherwise, so it is not offered as a button — clearing the choice is how
 * a visitor takes it back. A refund is already the card's own negative row.
 *
 * An incoming row gets one more: "This is a repayment". That is the owner's own
 * case — he pays the whole rent and his roommates pay him back — and without it
 * the Venmo reads as income, which inflates both sides of the cash flow and
 * leaves Rent at the full amount. Choosing it opens the picker for what it
 * repays, because a repayment with no target would take the money out of income
 * and put it nowhere.
 *
 * @param {object} ctx
 * @param {string} [ctx.flow]  what the statements say this is
 * @param {string} [ctx.decidedFlow]  what the visitor said it is
 * @param {boolean} [ctx.incoming]  money arriving, which is what a repayment is
 * @param {string} [ctx.repaymentFor]  the category it repays, if chosen
 * @param {Array<string>} [ctx.categories]  the categories to repay
 */
export function flowChoicesHtml({ flow, decidedFlow, incoming = false, repaymentFor = "", categories = [] }) {
  const choices = [
    [TRANSFER, "This is a transfer", "Money moved between your own accounts. Not spending."],
    [INCOME, "This is income", "Money you received. Not spending."],
    [INVESTING, "This is investing", "Money moved into a brokerage. Not spending, and counted as kept."],
  ];
  if (incoming) {
    choices.push([
      REPAYMENT,
      "This is a repayment",
      "Someone paying you back. Subtracted from what it paid for.",
    ]);
  }
  return `
    <p class="section-label">What this is</p>
    <div class="flow-choices" role="group" aria-label="What this is">
      ${choices
        .map(
          ([kind, label, why]) => `
        <button type="button" class="flow-choice${decidedFlow === kind ? " on" : ""}" data-pick-flow="${kind}" aria-pressed="${decidedFlow === kind ? "true" : "false"}">
          <span class="flow-choice-label">${escapeHtml(label)}</span>
          <span class="flow-choice-why">${escapeHtml(why)}</span>
        </button>`,
        )
        .join("")}
      <p class="caption flow-now">${
        decidedFlow
          ? `You marked this as ${escapeHtml((FLOW_LABELS[decidedFlow] || decidedFlow).toLowerCase())}.`
          : flow
            ? `As imported, this is ${escapeHtml((FLOW_LABELS[flow] || flow).toLowerCase())}.`
            : "As imported, this is spending."
      }</p>
    </div>
    ${decidedFlow === REPAYMENT ? repaymentTargetHtml({ repaymentFor, categories }) : ""}`;
}

/**
 * What a repayment pays back.
 *
 * The same chip style as the category list, and no second scroll: the sheet has
 * one scroll and this is part of it. The chips are the categories the visitor
 * can already file a charge under, so "repayment for Rent" is the same word the
 * charts use.
 */
export function repaymentTargetHtml({ repaymentFor = "", categories = [] }) {
  const chosen = String(repaymentFor || "");
  return `
    <div class="repayment-target" data-repayment-target>
      <p class="section-label">What it pays back</p>
      <div class="cat-list" role="listbox" aria-label="What this repayment pays back">
        ${(categories || [])
          .map(
            (name) => `
          <button type="button" class="cat-opt${name === chosen ? " picked" : ""}" data-pick-repayment="${escapeHtml(
            name,
          )}" role="option" aria-selected="${name === chosen ? "true" : "false"}">
            <span class="cat-opt-name"><span class="cat-opt-label">${escapeHtml(name)}</span></span>
            <span class="cat-tick" aria-hidden="true">✓</span>
          </button>`,
          )
          .join("")}
      </div>
      <p class="caption">${
        chosen
          ? `This money comes off ${escapeHtml(chosen)} for the month it landed in.`
          : "Pick what this pays back. Until then it stays income."
      }</p>
    </div>`;
}

export function editSheetHtml({
  row,
  categories,
  decisions,
  current,
  hidden,
  note,
  merchantCount,
  scopeToMerchant,
  flow = "",
  decidedFlow = "",
  series = null,
  scopeToSeries = false,
  seriesRule = null,
  incoming = false,
  repaymentFor = "",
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
          <span class="cat-opt-name">${swatch(decisions, name, index)}<span class="cat-opt-label">${escapeHtml(name)}</span></span>
          <span class="cat-now">now</span>
          <span class="cat-tick" aria-hidden="true">✓</span>
        </button>`,
        )
        .join("")}
      <button type="button" class="cat-opt cat-new" data-new-category>
        <span class="cat-opt-name"><span class="cat-opt-label">＋ New category…</span></span>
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

    ${seriesScopeHtml({ series, scopeToSeries, seriesRule, merchant })}

    ${flowChoicesHtml({ flow, decidedFlow, incoming, repaymentFor, categories })}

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
export function changesListHtml({ rows, categories, decisions }) {  const body = rows.length
    ? rows
        .map((row) => {
          // A flow the visitor set reads as what the charge is; a category as
          // what it is filed under; a hidden charge as not spending at all.
          // A repayment reads as what it pays back, because "this is a
          // repayment" on its own does not say which bill moved.
          const outcome = row.hidden
            ? "not spending"
            : row.flow === "repayment" && row.repaymentFor
              ? escapeHtml(repaymentLabel(row.repaymentFor))
              : row.flow
                ? `this is ${escapeHtml(FLOW_LABELS[row.flow] || row.flow)}`
                : escapeHtml(row.category);
          const what = row.kind === "category"
            ? `${escapeHtml(row.key)} is shown as ${escapeHtml(row.category)}`
            : row.kind === "series"
              ? // A repayment's target is already in the label, so it is not
                // said a second time after the arrow.
                row.flow === "repayment" && row.repaymentFor
                ? escapeHtml(ruleLabel(row))
                : `${escapeHtml(ruleLabel(row))} → ${row.hidden ? "not spending" : escapeHtml(row.category)}`
              : row.kind === "merchant"
                ? `${escapeHtml(merchantName(row.key))} → ${row.hidden ? "not spending" : escapeHtml(row.category)}`
                : `${escapeHtml(row.snapshot?.date || "A charge")} · ${escapeHtml(
                    row.snapshot?.description || "charge",
                  )}${row.snapshot?.amount ? ` · $${escapeHtml(row.snapshot.amount)}` : ""} → ${outcome}`;
          const why =
            row.kind === "series"
              ? row.flow === "repayment"
                ? "Money back every month, off that category"
                : "One repeating payment, not every charge from that payee"
              : row.kind === "merchant"
                ? "Every charge from this merchant"
                : row.kind === "category"
                  ? "Everywhere this category is shown"
                  : row.flow === "repayment"
                    ? "Money back, subtracted from that category"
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

/** The toast after a change, with one-tap undo. */
export function toastHtml(message) {
  if (!message) return "";
  return `
    <div class="toast" role="status">
      <span>${escapeHtml(message)}</span>
      <button type="button" data-undo>Undo</button>
    </div>`;
}

/**
 * The one-line notice about card payments, and the way into the list.
 *
 * It says the two numbers that matter — how many payments the statements agree
 * on, and how many the statements cannot explain — and nothing else. A visitor
 * who never taps it still gets the right totals, because a matched payment is a
 * transfer on both sides and an unmatched one is already counted as a lump.
 */
export function flowNoticeHtml({ model, open }) {
  if (!model) return "";
  // A payment is one pair, not two rows: the matched count is the number of
  // payments the statements agree on, and the unmatched count is already per
  // payment. Saying "72 card payments" would double every one of them.
  const payments = (model.pairs || []).filter((pair) => pair.kind === "card").length;
  const unmatched = (model.unmatchedPayments || []).length;
  if (!payments && !unmatched) return "";
  const parts = [];
  if (payments) {
    parts.push(`Matched ${payments} card payment${payments === 1 ? "" : "s"}`);
  }
  if (unmatched) {
    parts.push(`${unmatched} need${unmatched === 1 ? "s" : ""} a look`);
  }
  const tone = unmatched ? " flow-note-attention" : "";
  return `<button type="button" class="flow-note${tone}" data-flow-review aria-expanded="${open ? "true" : "false"}">
    <span class="flow-note-text">${escapeHtml(parts.join(" · "))}</span>
    <span class="flow-note-more" aria-hidden="true">${open ? "Hide" : "See them"} ›</span>
  </button>`;
}

/** One side of a pair: the date, the account and the line. */
function pairSide(row) {
  const date = formatTxDate(row.transaction_date);
  // One payment, shown twice: the amount reads the same on both lines, because
  // it is the same money leaving one account and arriving in the other.
  const amount = moneyExact(Math.abs(Number(row.amount) || 0));
  return `
    <span class="flow-side">
      <span class="flow-side-what">${escapeHtml(row.description || "—")}</span>
      <span class="flow-side-where">${escapeHtml(date)} · ${escapeHtml(row.card || "")}</span>
    </span>
    <span class="flow-side-amount">${escapeHtml(amount)}</span>`;
}

/**
 * The list behind the notice: every matched pair, then every payment the
 * statements cannot explain.
 *
 * A pair is shown as two lines joined, so it is obvious that one payment left
 * one account and arrived in another, and that neither is spending. An
 * unmatched payment says what would explain it, because uploading that
 * statement is the only thing that can.
 */
export function flowReviewHtml({ model }) {
  if (!model) return "";
  const pairs = model.pairs || [];
  const unmatched = model.unmatchedPayments || [];
  const pairRow = (pair) => {
    const out = pair.kind === "card" ? pair.bank : pair.out;
    const into = pair.kind === "card" ? pair.card : pair.into;
    const gap = pair.days === 0 ? "same day" : `${pair.days} day${pair.days === 1 ? "" : "s"} apart`;
    return `
      <div class="flow-pair">
        <div class="flow-pair-row">
          ${pairSide(out)}
        </div>
        <div class="flow-pair-arrow" aria-hidden="true">↓ ${escapeHtml(gap)}</div>
        <div class="flow-pair-row">
          ${pairSide(into)}
        </div>
      </div>`;
  };
  const unmatchedRow = (entry) => `
    <div class="flow-unmatched">
      <div class="flow-unmatched-main">
        <span class="flow-side-what">${escapeHtml(entry.row.description || "—")}</span>
        <span class="flow-side-where">${escapeHtml(formatTxDate(entry.row.transaction_date))} · ${escapeHtml(entry.row.card || "")}</span>
      </div>
      <span class="flow-side-amount">${escapeHtml(moneyExact(entry.row.amount))}</span>
      <p class="caption flow-unmatched-hint">${escapeHtml(entry.hint)}</p>
      <button type="button" class="ghost compact" data-tx-edit="${escapeHtml(entry.row.tx_id || "")}" aria-label="Change ${escapeHtml(entry.row.description || "this payment")}">Change</button>
    </div>`;

  return `
  <div class="sheet-backdrop" data-sheet-close></div>
  <section class="sheet flow-sheet" role="dialog" aria-modal="true" aria-labelledby="flow-review-title">
    <div class="sheet-grip" aria-hidden="true"></div>
    <div class="sheet-head">
      <h3 id="flow-review-title">Card payments</h3>
      <button type="button" class="ghost compact" data-sheet-close>Done</button>
    </div>
    <p class="caption">A payment from your account to your card moves your own money, so it is not spending on either side. Counting it twice is the thing to avoid.</p>

    <p class="section-label">Matched ${pairs.length ? `(${pairs.length})` : ""}</p>
    ${
      pairs.length
        ? pairs.map(pairRow).join("")
        : `<p class="sheet-empty">No payment is matched yet. Upload both the account statement and the card statement that cover the same dates.</p>`
    }

    <p class="section-label">Needs a look ${unmatched.length ? `(${unmatched.length})` : ""}</p>
    ${
      unmatched.length
        ? unmatched.map(unmatchedRow).join("")
        : `<p class="sheet-empty">Every payment is explained by a statement you have uploaded.</p>`
    }
  </section>`;
}
