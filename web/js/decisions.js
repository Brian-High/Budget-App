/** What the visitor decided about their own spending.
 *
 * Statements are read-only: every re-upload parses to the same rows. A
 * decision is a separate, small record of disagreements — this charge is not
 * really groceries, that payment is not spending — applied on top of whatever
 * the statements say. Keeping them apart means a new upload cannot undo a
 * decision, and forgetting the statements does not throw the decisions away.
 *
 * Five kinds, each with its own identity:
 *   tx       one charge, by its stable transaction id
 *   series   one repeating payment: payee, amount range and day window
 *   merchant every charge whose merchant name normalizes to the same key
 *   category a display rename ("Merchandise" reads "Household")
 *   note     free text on one charge
 *
 * A transaction decision also carries the merchant key of the row it was made
 * on, so if the bank rewords a description the decision can be re-linked
 * instead of silently forgotten.
 *
 * A decision can also say a charge is a **repayment**: money someone sent back
 * for something the visitor paid for. That is not a flow and not a category —
 * it is both at once, because it says what the money was *and* which charge it
 * belongs against. `repaymentFor` holds the category it repays; the row's flow
 * becomes ``repayment`` so every total knows to treat it as a reduction rather
 * than as income.
 *
 * The order they are listed in is the order they win in: a charge's own
 * decision, then the repeating payment it belongs to, then its merchant. A
 * one-off edit is never overwritten by a rule the visitor saved for a series.
 */

import { merchantKey, merchantName, seriesRuleFor } from "./repeating.js";

export { merchantKey, merchantName };

export const DECISION_VERSION = 3;

/** What a decision can say about a charge. */
export const NOT_SPENDING = "not-spending";

/** The flows a visitor can put a charge into by hand. A flow is what the row
 * *is* — spending, income, a refund, a transfer, money invested — and it
 * outranks the guess the statements support. ``repayment`` is here too: it is a
 * flow the visitor can choose, and choosing it also asks what it repays. */
export const DECIDABLE_FLOWS = ["spending", "income", "refund", "transfer", "investing", "repayment"];

/** The two views the app opens in. Remembered, because a visitor who wants cash
 * flow wants it every time. */
export const DECIDABLE_VIEWS = ["spending", "cashflow"];

/** Kept short so the JSON a visitor downloads stays readable. */
export const DECISION_KINDS = ["tx", "series", "merchant", "category", "note"];

function text(value, max = 120) {
  return String(value ?? "").trim().slice(0, max);
}

function cents(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number) : 0;
}

function emptyStore() {
  return {
    version: DECISION_VERSION,
    tx: {},
    series: {},
    merchant: {},
    category: {},
    note: {},
    // The categories the visitor invented in the sheet, under their own names.
    //
    // A category is otherwise only real because a statement row, a rename or a
    // rule names it. One made up in the sheet and filed on a single charge is
    // real to the visitor — they can see it on that charge and in Filters — but
    // nothing durable named it, so a re-upload lost it and a backup never
    // carried it. Kept apart from the renames because it is not a rename: there
    // is no bank name underneath it to go back to.
    known: [],
    // Which categories the visitor has switched off. Kept here so it travels
    // with the backup file and lives in the same record as everything else the
    // visitor decided.
    categories: { off: [], on: [] },
    // The view the visitor last used. Not a decision about a charge, but it
    // travels with the backup for the same reason the switches do: it is the
    // visitor's own setting, and it should not reset on every reload.
    view: "",
  };
}

/** A fresh, empty set of decisions. */
export function emptyDecisions() {
  return emptyStore();
}

function snapshotOf(row) {
  return {
    date: String(row?.transaction_date ?? "").slice(0, 10),
    amount: Number(row?.amount).toFixed(2),
    description: text(row?.description, 120),
    card: text(row?.card, 60),
  };
}

function isSnapshot(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanSnapshot(value) {
  if (!isSnapshot(value)) return null;
  return {
    date: text(value.date, 10),
    amount: text(value.amount, 20),
    description: text(value.description, 120),
    card: text(value.card, 60),
  };
}

/**
 * Rebuild a decisions object from stored or imported JSON.
 *
 * Anything unreadable is dropped rather than throwing: a half-written record
 * must never stop the app from opening. Returns ``{ decisions, dropped }`` so
 * the caller can say how much was ignored.
 */
export function normalizeDecisions(raw) {
  const out = emptyStore();
  let dropped = 0;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { decisions: out, dropped: 0 };
  }

  for (const [id, value] of Object.entries(raw.tx || {})) {
    if (typeof id !== "string" || !id) {
      dropped += 1;
      continue;
    }
    if (!value || typeof value !== "object") {
      dropped += 1;
      continue;
    }
    const category = text(value.category, 60);
    const hidden = value.hidden === true;
    let flow = DECIDABLE_FLOWS.includes(value.flow) ? value.flow : "";
    let repaymentFor = flow === "repayment" ? text(value.repaymentFor, 60) : "";
    // A repayment with no target would take the money out of income and put it
    // nowhere, so it is not an answer. The flow is dropped and the charge falls
    // back to what its statement said, which is safer than a row that silently
    // counts as neither.
    if (flow === "repayment" && !repaymentFor) {
      flow = "";
      repaymentFor = "";
    }
    if (!category && !hidden && !flow) {
      dropped += 1;
      continue;
    }
    out.tx[id] = {
      category: category || "",
      hidden,
      flow,
      // What a repayment pays back. Kept beside the flow because the pair is the
      // whole answer: "this is money back, against Rent".
      repaymentFor,
      merchant: text(value.merchant, 120),
      snapshot: cleanSnapshot(value.snapshot),
      at: text(value.at, 40),
    };
  }

  for (const [id, value] of Object.entries(raw.series || {})) {
    if (typeof id !== "string" || !id || !value || typeof value !== "object") {
      dropped += 1;
      continue;
    }
    const payee = text(value.payee, 120);
    const category = text(value.category, 60);
    const low = cents(value.lowCents);
    const high = cents(value.highCents);
    if (!payee || (!category && value.hidden !== true && value.flow !== "repayment")) {
      dropped += 1;
      continue;
    }
    if (high < low) {
      dropped += 1;
      continue;
    }
    out.series[id] = {
      payee,
      // Which way the money goes. A payee that both bills and pays back is two
      // series, and the direction is what keeps a rule for the rent from
      // answering for the repayment of it.
      direction: value.direction === "in" ? "in" : "out",
      // The person the bank named, so a change line can say "Venmo from J Kim"
      // long after the charges it was read from are gone.
      counterparty: text(value.counterparty, 60),
      cadence: ["monthly", "biweekly", "annual"].includes(value.cadence) ? value.cadence : "monthly",
      amountCents: cents(value.amountCents) || Math.round((low + high) / 2),
      lowCents: low,
      highCents: high,
      day: Math.min(31, Math.max(0, Number(value.day) || 0)),
      window: Math.min(31, Math.max(0, Number(value.window) || 0)),
      category: category || "",
      // A series can be a repayment too: the roommate's Venmo comes back every
      // month for the same half of the rent.
      flow: DECIDABLE_FLOWS.includes(value.flow) ? value.flow : "",
      repaymentFor: value.flow === "repayment" ? text(value.repaymentFor, 60) : "",
      hidden: value.hidden === true,
      at: text(value.at, 40),
    };
  }

  for (const [key, value] of Object.entries(raw.merchant || {})) {
    if (typeof key !== "string" || !key || !value || typeof value !== "object") {
      dropped += 1;
      continue;
    }
    const category = text(value.category, 60);
    const hidden = value.hidden === true;
    if (!category && !hidden) {
      dropped += 1;
      continue;
    }
    out.merchant[key] = { category: category || "", hidden, at: text(value.at, 40) };
  }

  for (const [from, to] of Object.entries(raw.category || {})) {
    const name = text(to, 60);
    if (typeof from !== "string" || !from || !name || from === name) {
      dropped += 1;
      continue;
    }
    out.category[from] = name;
  }

  // Category switches: only names, and only the two lists the app understands.
  const switches = raw.categories;
  if (switches && typeof switches === "object" && !Array.isArray(switches)) {
    const clean = (list) =>
      [...new Set((Array.isArray(list) ? list : []).map((name) => text(name, 60)).filter(Boolean))];
    out.categories = { off: clean(switches.off), on: clean(switches.on) };
  }

  // Categories the visitor invented. Names only, in the order they were made, so
  // a backup made on one browser brings them back on another.
  if (Array.isArray(raw.known)) {
    const seen = new Set();
    for (const name of raw.known) {
      const label = text(name, 60);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      out.known.push(label);
    }
  }

  if (DECIDABLE_VIEWS.includes(raw.view)) out.view = raw.view;

  for (const [id, note] of Object.entries(raw.note || {})) {
    const body = text(note, 280);
    if (typeof id !== "string" || !id || !body) {
      dropped += 1;
      continue;
    }
    out.note[id] = body;
  }

  return { decisions: out, dropped };
}

/** How many decisions are in the store, for the "Your changes" count. */
export function countDecisions(decisions) {
  const d = decisions || emptyStore();
  return (
    Object.keys(d.tx || {}).length +
    Object.keys(d.series || {}).length +
    Object.keys(d.merchant || {}).length +
    Object.keys(d.category || {}).length +
    Object.keys(d.note || {}).length +
    // A category the visitor invented is a change worth counting and worth
    // backing up: nothing in the statements would bring it back.
    (d.known || []).length +
    // A switched-off category is a change worth counting and worth backing up,
    // but One-offs starting off is the default, not something the visitor did.
    (d.categories?.off || []).length
  );
}

export function hasDecisions(decisions) {
  return countDecisions(decisions) > 0;
}

function stamp() {
  return new Date().toISOString();
}

/** Record a change to one charge. ``patch`` may set category, hidden or note. */
export function setTransactionDecision(decisions, row, patch = {}) {
  const next = normalizeDecisions(decisions).decisions;
  const id = row?.tx_id;
  if (!id) return next;
  const current = next.tx[id] || {
    category: "",
    hidden: false,
    merchant: merchantKey(row?.description),
    snapshot: snapshotOf(row),
    at: "",
  };
  const merged = { ...current, flow: current.flow || "" };
  if ("category" in patch) merged.category = text(patch.category, 60);
  if ("hidden" in patch) merged.hidden = patch.hidden === true;
  if ("flow" in patch) {
    const flow = String(patch.flow || "");
    merged.flow = DECIDABLE_FLOWS.includes(flow) ? flow : "";
  }
  // What a repayment pays back. It travels with the flow rather than beside it,
  // because a repayment with no target is not an answer: it would take the money
  // out of income and put it nowhere.
  if ("repaymentFor" in patch) merged.repaymentFor = text(patch.repaymentFor, 60);
  if (merged.flow !== "repayment") merged.repaymentFor = "";
  merged.merchant = current.merchant || merchantKey(row?.description);
  merged.snapshot = current.snapshot || snapshotOf(row);
  merged.at = stamp();

  if (merged.category || merged.hidden || merged.flow) next.tx[id] = merged;
  else delete next.tx[id];

  if ("note" in patch) {
    const body = text(patch.note, 280);
    if (body) next.note[id] = body;
    else delete next.note[id];
  }
  return next;
}

/**
 * Record a change that covers every charge from one merchant.
 *
 * This is the blunt answer: every Venmo send, every cheque. It is kept for the
 * merchants where that is right, and a series rule is what to reach for when it
 * is not.
 */
export function setMerchantDecision(decisions, description, patch = {}) {
  const next = normalizeDecisions(decisions).decisions;
  const key = merchantKey(description);
  if (!key) return next;
  const current = next.merchant[key] || { category: "", hidden: false, at: "" };
  const merged = { ...current, at: stamp() };
  if ("category" in patch) merged.category = text(patch.category, 60);
  if ("hidden" in patch) merged.hidden = patch.hidden === true;
  if (merged.category || merged.hidden) next.merchant[key] = merged;
  else delete next.merchant[key];
  return next;
}

/**
 * Save a repeating payment as a rule.
 *
 * The rule is the series' own numbers — payee, amount range, day window — so it
 * applies to next month's charge before there are three of them to detect
 * anything from. Its id is the series' id, so tapping the same series twice
 * replaces the rule rather than stacking a second one on top.
 */
export function setSeriesDecision(decisions, series, patch = {}) {
  const next = normalizeDecisions(decisions).decisions;
  const payee = text(series?.payeeKey, 120);
  if (!payee) return next;
  const id = text(series?.id, 160) || payee;
  const current = next.series[id] || {
    payee,
    direction: series?.direction === "in" ? "in" : "out",
    counterparty: text(series?.counterparty, 60),
    cadence: "monthly",
    amountCents: cents(series?.amountCents ?? Number(series?.amount) * 100),
    lowCents: cents(series?.lowCents ?? Number(series?.amountLow) * 100),
    highCents: cents(series?.highCents ?? Number(series?.amountHigh) * 100),
    day: Number(series?.day) || 0,
    window: Number(series?.window) || 0,
    category: "",
    flow: "",
    repaymentFor: "",
    hidden: false,
    at: "",
  };
  const merged = { ...current, at: stamp() };
  if ("category" in patch) merged.category = text(patch.category, 60);
  if ("hidden" in patch) merged.hidden = patch.hidden === true;
  if ("flow" in patch) {
    const flow = String(patch.flow || "");
    merged.flow = DECIDABLE_FLOWS.includes(flow) ? flow : "";
  }
  if ("repaymentFor" in patch) merged.repaymentFor = text(patch.repaymentFor, 60);
  if (merged.flow !== "repayment") merged.repaymentFor = "";
  // A repayment series is an answer on its own: the roommate's Venmo comes back
  // every month and there is no category to file it under, because it is money
  // back rather than money spent.
  if (merged.category || merged.hidden || merged.flow === "repayment") next.series[id] = merged;
  else delete next.series[id];
  return next;
}

/** Rename a category everywhere it is shown. */
export function setCategoryRename(decisions, from, to) {
  const next = normalizeDecisions(decisions).decisions;
  const name = text(to, 60);
  const source = text(from, 60);
  if (!source) return next;
  if (!name || name === source) delete next.category[source];
  else next.category[source] = name;
  return next;
}

/**
 * Add a category the visitor invented in the sheet.
 *
 * It is stored as a name of its own, not as a rename of a built-in one: there is
 * no bank wording underneath it to go back to, and nothing in the statements
 * names it, so without this it would exist only on the charges it was filed on
 * and would be gone from Filters after a re-upload or a reload.
 */
export function addCategory(decisions, name) {
  const next = normalizeDecisions(decisions).decisions;
  const label = text(name, 60);
  if (!label) return next;
  if (!next.known.includes(label)) next.known.push(label);
  return next;
}

/** Put a category back to its built-in name, and un-rename anything pointing at it. */
export function clearCategoryRename(decisions, from) {
  const next = normalizeDecisions(decisions).decisions;
  delete next.category[text(from, 60)];
  return next;
}

/** Drop a decision by kind and key. */
export function removeDecision(decisions, kind, key) {
  const next = normalizeDecisions(decisions).decisions;
  if (!DECISION_KINDS.includes(kind)) return next;
  if (next[kind] && Object.prototype.hasOwnProperty.call(next[kind], key)) {
    delete next[kind][key];
  }
  return next;
}

/** Apply a display rename. Unknown categories pass through untouched. */
export function renameCategory(decisions, category) {
  const map = decisions?.category || {};
  return Object.prototype.hasOwnProperty.call(map, category) ? map[category] : category;
}

/**
 * The category and visibility a single charge ends up with.
 *
 * Precedence, most specific first: a decision on this charge, then the
 * repeating payment it belongs to, then a decision on its merchant, then
 * whatever the statements said. The same order the sheet offers, so what the
 * visitor picked is what they get — and a one-off edit is never overwritten by
 * a rule saved for the series around it.
 */
export function decisionFor(decisions, row) {
  const d = decisions || emptyStore();
  const tx = row?.tx_id ? d.tx?.[row.tx_id] : null;
  const key = merchantKey(row?.description);
  const rule = seriesRuleFor(d, row);
  const merchant = key ? d.merchant?.[key] : null;
  const note = row?.tx_id ? d.note?.[row.tx_id] || "" : "";
  // What the visitor said this money is. A charge's own answer wins, then the
  // repeating payment it belongs to, then its merchant — the same order the
  // category follows, so the two never disagree about who is in charge.
  const flow = tx?.flow || rule?.flow || "";
  const repaymentFor =
    flow === "repayment"
      ? tx?.flow === "repayment"
        ? tx.repaymentFor
        : rule?.flow === "repayment"
          ? rule.repaymentFor
          : ""
      : "";
  return {
    category: tx?.category || rule?.category || merchant?.category || "",
    hidden: Boolean(tx?.hidden || rule?.hidden || merchant?.hidden),
    // A flow is per charge: "this one was a transfer" is about this row, not
    // every row from the merchant.
    flow,
    // Which category a repayment pays back, for the row that is money back.
    repaymentFor: repaymentFor || "",
    note,
    merchantKey: key,
    fromSeries: Boolean(!tx?.category && rule?.category),
    seriesId: rule?.id || "",
    fromMerchant: Boolean(!tx?.category && !rule?.category && merchant?.category),
    hiddenFromMerchant: Boolean(!tx?.hidden && merchant?.hidden),
    hiddenFromSeries: Boolean(!tx?.hidden && rule?.hidden),
    fromSeriesFlow: Boolean(!tx?.flow && rule?.flow),
  };
}

/**
 * The category a charge is shown under, decisions included.
 *
 * Used where a row is read before the full pipeline has run — the card totals
 * and the drill-downs — so a switch and a decision agree with the charts.
 *
 * ``normalize`` is the caller's category normaliser. It is passed in rather
 * than imported because ``plot_categories.js`` already depends on this module,
 * and a cycle between the two would make which-side-loads-first matter.
 */
export function displayedCategory(decisions, row, normalize = null) {
  const decided = decisionFor(decisions, row).category;
  if (decided) return renameCategory(decisions, decided);
  const raw = row?.category;
  const normalised = normalize ? normalize(raw) : raw || "";
  return renameCategory(decisions, normalised);
}

/** Every decision, flattened for the "Your changes" list, newest first. */
export function listDecisions(decisions) {
  const d = normalizeDecisions(decisions).decisions;
  const rows = [];
  for (const [id, value] of Object.entries(d.tx)) {
    rows.push({
      kind: "tx",
      key: id,
      category: value.category,
      hidden: value.hidden,
      flow: value.flow || "",
      repaymentFor: value.repaymentFor || "",
      merchant: value.merchant,
      snapshot: value.snapshot,
      note: d.note[id] || "",
      at: value.at,
    });
  }
  for (const [id, value] of Object.entries(d.series)) {
    rows.push({
      kind: "series",
      key: id,
      payee: value.payee,
      direction: value.direction,
      counterparty: value.counterparty,
      cadence: value.cadence,
      amountCents: value.amountCents,
      lowCents: value.lowCents,
      highCents: value.highCents,
      day: value.day,
      window: value.window,
      category: value.category,
      flow: value.flow || "",
      repaymentFor: value.repaymentFor || "",
      hidden: value.hidden,
      at: value.at,
    });
  }
  for (const [key, value] of Object.entries(d.merchant)) {
    rows.push({
      kind: "merchant",
      key,
      category: value.category,
      hidden: value.hidden,
      at: value.at,
    });
  }
  for (const [from, to] of Object.entries(d.category)) {
    rows.push({ kind: "category", key: from, category: to, hidden: false, at: "" });
  }
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)) || a.key.localeCompare(b.key));
  return rows;
}

/**
 * True when a decision was filed against a charge that is no longer present.
 *
 * This is the "the bank reworded it" case: the decision is kept, never
 * silently reapplied to a different charge, and the visitor is told.
 */
export function orphanedTransactions(decisions, rows) {
  const d = normalizeDecisions(decisions).decisions;
  const live = new Set((rows || []).map((row) => row.tx_id).filter(Boolean));
  return Object.entries(d.tx)
    .filter(([id]) => !live.has(id))
    .map(([id, value]) => ({ kind: "tx", key: id, ...value }));
}

/**
 * Try to re-file a decision whose charge has gone.
 *
 * A reworded description keeps its date and amount, so those two plus the card
 * are enough to recognise the same charge. Only an unambiguous match moves;
 * two candidates leave the decision orphaned rather than guess.
 */
export function relinkDecision(decisions, orphan, rows) {
  const d = normalizeDecisions(decisions).decisions;
  const snap = orphan?.snapshot;
  if (!snap?.date || !snap?.amount) return null;
  const live = new Set((rows || []).map((row) => row.tx_id));
  const candidates = (rows || []).filter(
    (row) =>
      String(row.transaction_date).slice(0, 10) === snap.date &&
      Number(row.amount).toFixed(2) === snap.amount &&
      (!snap.card || String(row.card) === snap.card) &&
      !live.has(orphan.key),
  );
  if (candidates.length !== 1) return null;
  const target = candidates[0];
  if (!target.tx_id) return null;
  const next = { ...d, tx: { ...d.tx } };
  delete next.tx[orphan.key];
  next.tx[target.tx_id] = {
    ...orphan,
    key: undefined,
    snapshot: snapshotOf(target),
    merchant: merchantKey(target.description),
  };
  return normalizeDecisions(next).decisions;
}

/** The JSON a visitor downloads: decisions only, never statement data. */
export function exportDecisions(decisions) {
  const d = normalizeDecisions(decisions).decisions;
  return {
    app: "budget-app",
    kind: "decisions",
    version: DECISION_VERSION,
    exported: new Date().toISOString(),
    decisions: d,
  };
}

/**
 * Read a downloaded decisions file back.
 *
 * Accepts the wrapper this app writes and a bare decisions object, so a file
 * someone edited by hand still loads.
 */
export function importDecisions(payload) {
  const body = payload && typeof payload === "object" ? payload : null;
  if (!body) return { decisions: emptyStore(), dropped: 0, ok: false };
  const source = body.decisions && typeof body.decisions === "object" ? body.decisions : body;
  const { decisions, dropped } = normalizeDecisions(source);
  const looksLikeDecisions =
    "tx" in source ||
    "series" in source ||
    "merchant" in source ||
    "category" in source ||
    "note" in source ||
    "known" in source ||
    "categories" in source;
  return { decisions, dropped, ok: looksLikeDecisions };
}
