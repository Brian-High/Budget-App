/** Does this line read like a card payment rather than a purchase?
 *
 * Only the reading is left here. The prompt that used to offer to hide these is
 * gone: a payment is now a transfer when the bank debit that paid it is in the
 * statements too, and a single lump when it is not, so there is nothing left for
 * the visitor to answer. ``flow.js`` decides which, and the sheet's "This is a
 * transfer" is the correction when it guesses wrong.
 */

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
