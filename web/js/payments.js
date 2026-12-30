/** Spot payments and transfers, and offer to keep them out of the totals.
 *
 * Import used to drop these silently. A visitor could not see them, could not
 * disagree, and could not get them back. This finds them instead, says how many
 * and how much, and lets one tap hide them — through the same decision store as
 * every other change, so it is reversible from "Your changes" like the rest.
 */

import { merchantKey } from "./decisions.js";

/** Descriptions that name a card payment rather than a purchase. */
const PAYMENT_WORDS = [
  "PAYMENT",
  "PYMT",
  "AUTOPAY",
  "AUTO PAY",
  "THANK YOU",
  "TRANSFER",
  "ONLINE BANKING",
  "BALANCE TRANSFER",
  "CASH ADVANCE",
];

/** A merchant that happens to contain a word like "payment" (a water bill paid
 * by card) is still spending, so the description has to read like a
 * card-servicing line, not merely contain the word. */
const PAYMENT_PHRASES = [
  /^(AMEX|AMERICAN EXPRESS|DISCOVER|CHASE|CITI|CAPITAL ONE|BARCLAYS|SYNCHRONY)\b.*\b(PAYMENT|PYMT|EPAYMENT)\b/,
  /\b(PAYMENT|PYMT|EPAYMENT)\b\s*(THANK YOU|RECEIVED|POSTED|-)/,
  /^(AUTOPAY|AUTO PAY)\b/,
  /\b(ONLINE|MOBILE|INTERNET)\s+(BANKING\s+)?(PAYMENT|TRANSFER)\b/,
  /\bTRANSFER\b.*\b(TO|FROM)\b\s+(CHECKING|SAVINGS|ACCOUNT)\b/,
  /\bBALANCE TRANSFER\b/,
  /^PAYMENT\b/,
  /^THANK YOU\b/,
  /^(CARDMEMBER|CARD MEMBER)\b/,
];

/** Words that mark a bill paid by card rather than a card payment. */
const BILL_WORDS = [
  "BILL",
  "UTILITY",
  "UTILITIES",
  "INSURANCE",
  "RENT",
  "MORTGAGE",
  "LOAN",
  "TUITION",
  "TAX",
  "SUBSCRIPTION",
  "MEMBERSHIP",
  "INVOICE",
];

export function looksLikePayment(description) {
  const text = String(description ?? "").toUpperCase().replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (BILL_WORDS.some((word) => new RegExp(`\\b${word}\\b`).test(text))) return false;
  if (PAYMENT_PHRASES.some((pattern) => pattern.test(text))) return true;
  // A short line that is mostly a payment word: "PAYMENT RECEIVED".
  const words = text.split(" ").filter(Boolean);
  if (words.length > 3) return false;
  return PAYMENT_WORDS.some((word) => new RegExp(`\\b${word}\\b`).test(text));
}

/**
 * Group the payment-looking rows in a statement set.
 *
 * Returns one entry per merchant name, largest total first, each carrying the
 * rows it would hide so the prompt can name a count and a dollar total.
 */
export function paymentCandidates(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    if (!looksLikePayment(row.description)) continue;
    if (!row.tx_id) continue;
    const key = merchantKey(row.description) || String(row.description).toUpperCase();
    const entry = groups.get(key) || {
      key,
      description: row.description,
      rows: [],
      total: 0,
      cards: new Set(),
      months: new Set(),
    };
    entry.rows.push(row);
    entry.total += Number(row.amount) || 0;
    if (row.card) entry.cards.add(row.card);
    entry.months.add(String(row.transaction_date).slice(0, 7));
    groups.set(key, entry);
  }
  return [...groups.values()]
    .map((entry) => ({
      ...entry,
      count: entry.rows.length,
      cards: [...entry.cards].sort(),
      months: [...entry.months].sort(),
    }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
}

/**
 * Payments the visitor has not yet answered for.
 *
 * A merchant that already has a decision — hidden or given a category — has
 * been considered, so it is not offered again. That keeps the prompt from
 * nagging on every visit after it has been dismissed.
 */
export function unhandledPayments(rows, decisions) {
  const answered = new Set(Object.keys(decisions?.merchant || {}));
  return paymentCandidates(rows).filter((entry) => !answered.has(entry.key));
}

/** The one-line summary the prompt shows: "12 charges · $6,000.00 · Amex". */
export function paymentSummary(entry) {
  const count = entry.count;
  const noun = count === 1 ? "charge" : "charges";
  const money = Math.abs(entry.total).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const cards = entry.cards.length ? ` · ${entry.cards.join(", ")}` : "";
  return `${count} ${noun} · $${money}${cards}`;
}
