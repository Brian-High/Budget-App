/** Money moved into an investment account, and the words that give it away.
 *
 * A brokerage transfer is neither spending nor a move between two accounts the
 * app can see: the money left the checking account and went somewhere the app
 * has no statement for. Counted as spending it would say the visitor spent
 * their savings; left out entirely it would vanish. So it is its own flow,
 * ``investing``, and the cash flow view treats it as money kept rather than
 * money spent.
 *
 * Two questions, kept apart:
 *
 *   which way did the money go?   the caller answers this, from the bank's own
 *                                 Type column (Debit/Credit), never from words
 *                                 in the description. A Capital One 360 export
 *                                 writes "Withdrawal to ROBINHOOD" for a
 *                                 contribution, so "Withdrawal" there means
 *                                 money left the checking account — the
 *                                 opposite of what it means at a broker.
 *   does this name a place to invest?   this module answers this, from the
 *                                 description alone.
 *
 * The traps the tests pin:
 *
 *   - "FIDELITY" alone is also an insurance company and a title company, so it
 *     needs a reading that says money went to an account.
 *   - money *arriving* from a brokerage is a withdrawal, not a contribution,
 *     and the caller never asks about money coming in.
 *   - a sale, a redemption or a broker's fee is not money invested.
 *   - a "Cash App Cash" debit is not a crypto purchase.
 *
 * Pure data, no DOM. Mirrors investing.py.
 */

/**
 * Firms whose name alone means investing, because no other business shares it.
 *
 * The list is deliberately broad: the owner's ask was that any outflow naming
 * one of the big firms counts, without needing to know which wording the bank
 * chose that month.
 */
const INVESTING_PLACES = [
  // The brokerages and robo-advisors people actually use.
  "ROBINHOOD",
  "VANGUARD",
  "CHARLES SCHWAB",
  "SCHWAB",
  "E*TRADE",
  "ETRADE",
  "E TRADE",
  "MORGAN STANLEY",
  "TD AMERITRADE",
  "AMERITRADE",
  "MERRILL LYNCH",
  "MERRILL EDGE",
  "INTERACTIVE BROKERS",
  "IBKR",
  "WEBULL",
  "PUBLIC.COM",
  "PUBLIC INVEST",
  "SOFI INVEST",
  "ALLY INVEST",
  "WEALTHFRONT",
  "BETTERMENT",
  "M1 FINANCE",
  "FUNDRISE",
  "EMPOWER",
  "T. ROWE PRICE",
  "T ROWE PRICE",
  "EDWARD JONES",
  "JPMORGAN SELF-DIRECTED",
  "J.P. MORGAN SELF-DIRECTED",
  "CHASE YOU INVEST",
  // A firm's own brand name for its brokerage account.
  "FIDELITY INVESTMENTS",
  "FIDELITY BROKERAGE",
  "FIDELITY ACCOUNT",
  // Crypto, which is an investment account by another name.
  "COINBASE",
  "KRAKEN",
  "GEMINI",
  "CRYPTO.COM",
  "BINANCE",
  "BITSTAMP",
];

/**
 * Firms whose name is also an ordinary word, a surname or another business, so
 * the name alone is not enough. Each needs either a reading that says money went
 * to an account, or a firm-specific phrase that only a broker uses.
 *
 * "FIDELITY" is an insurer and a title company, "STASH" is a hotel's name,
 * "MERRILL" is a street, "ACORNS" is a café, "GEMINI" is a horoscope and a
 * bicycle, "PUBLIC" is a pub.
 */
const INVESTING_PLACES_NEEDING_CONTEXT = ["FIDELITY", "STASH", "MERRILL", "ACORNS", "GEMINI", "PUBLIC"];

/**
 * A firm's own name for its investing product, which settles an ambiguous name
 * on its own: "FIDELITY ACCOUNT", "STASH INVESTING", "ACORNS INVEST".
 */
const FIRM_PRODUCT_PHRASES = [
  "FIDELITY ACCOUNT",
  "FIDELITY BROKERAGE",
  "FIDELITY INVESTMENTS",
  "STASH INVEST",
  "ACORNS INVEST",
  "MERRILL EDGE",
  "MERRILL LYNCH",
  "GEMINI TRUST",
  "PUBLIC INVEST",
  "PUBLIC.COM",
];

/** Words that mean an account rather than a shop. */
const INVESTING_ACCOUNT_WORDS =
  /\b(BROKERAGE|INVESTMENT|INVESTMENTS|INVESTING|IRA|ROTH|401K|401\(K\)|403B|BROKER|SELF-DIRECTED|MUTUAL FUND|ETF)\b/;

/** The words a contribution reads with: money into an account. */
const TRANSFER_READING =
  /\b(TRANSFER|XFER|CONTRIBUTION|CONTRIB|DEPOSIT|BUY|PURCHASE|ACH|AUTOMATIC|AUTO|ONLINE|RECURRING|FUNDING|INVEST|MONEYLINK|DIRECT)\b/;

/**
 * Selling, redeeming or collecting a dividend is money coming back out of the
 * account, not money going in. "Withdrawal" is deliberately absent: a bank
 * writes "Withdrawal to ROBINHOOD" for a contribution, and the direction is the
 * caller's to decide.
 */
const COMING_BACK = /\b(SELL|SALE|REDEMPTION|DIVIDEND|INTEREST PAID|PROCEEDS)\b/;

/** A broker's fee is a cost, not money invested. */
const BROKER_FEE = /\b(FEE|FEES|COMMISSION)\b/;

/** Other businesses an ambiguous firm's name also belongs to. */
const OTHER_BUSINESS =
  /\b(INSURANCE|PREMIUM|HOTEL|MOTEL|INN|CAFE|COFFEE|RESTAURANT|DINER|TITLE|ESCROW|LIFE|ANNUITY)\b/;

/**
 * A card purchase at a payment app, which is spending however the app is
 * named: "Debit Card Purchase - Cash App Cash App Ca" is a purchase, not a
 * crypto buy.
 */
const CARD_PURCHASE = /\b(DEBIT CARD PURCHASE|POS PURCHASE|CARD PURCHASE|PURCHASE AUTHORIZED)\b/;

function upper(value) {
  return String(value ?? "").toUpperCase().replace(/\s+/g, " ").trim();
}

function patternFor(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Alphanumerics either side are what make a match a different word, so
  // "STASH" does not match "STASHHOUSE".
  return new RegExp(`(?<![A-Z0-9])${escaped}(?![A-Z0-9])`);
}

const PLACE_PATTERNS = INVESTING_PLACES.map((name) => [name, patternFor(name)]);
const CONTEXT_PATTERNS = INVESTING_PLACES_NEEDING_CONTEXT.map((name) => [name, patternFor(name)]);

function firstPlace(text) {
  for (const [name, pattern] of PLACE_PATTERNS) {
    if (pattern.test(text)) return name;
  }
  return "";
}

/** The ambiguous firm a line names, or "". Only asked when no place matched. */
function ambiguousPlace(text) {
  for (const [name, pattern] of CONTEXT_PATTERNS) {
    if (pattern.test(text)) return name;
  }
  return "";
}

function hasFirmProduct(text) {
  return FIRM_PRODUCT_PHRASES.some((phrase) => text.includes(phrase));
}

/**
 * True when a description names a place to invest.
 *
 * This asks only what the line says. Whether the money went *in* is the
 * caller's question — see ``looksLikeInvestment``.
 */
export function namesInvestmentAccount(description) {
  const text = upper(description);
  if (!text) return false;
  if (firstPlace(text)) return true;
  if (hasFirmProduct(text)) return true;
  if (ambiguousPlace(text)) return true;
  return INVESTING_ACCOUNT_WORDS.test(text);
}

/**
 * True when a description names a brokerage, a retirement account or a robo
 * account and does not read as money coming back out of it.
 *
 * Direction is the caller's job: a caller with the bank's Type column should
 * pass ``direction`` so a line worded "Withdrawal to ROBINHOOD" is read as the
 * contribution it is. Without one, the description's own words have to carry
 * the reading, which is the narrower, safer answer.
 *
 * @param {string} description
 * @param {object} [options]
 * @param {"out"|"in"|""} [options.direction]  which way the money went
 */
export function looksLikeInvestment(description, { direction = "" } = {}) {
  const text = upper(description);
  if (!text) return false;
  // Money arriving is a withdrawal from the account, whatever it is called.
  if (direction === "in") return false;
  // A card purchase at a payment app is spending, not an investment.
  if (CARD_PURCHASE.test(text)) return false;
  if (COMING_BACK.test(text) || BROKER_FEE.test(text)) return false;

  const named = namesInvestmentAccount(text);
  if (!named) return false;

  // An ambiguous name — "FIDELITY" on its own, "THE STASH HOTEL" — needs more
  // than the word. A firm's own product name settles it; otherwise the line has
  // to read like money into an account, and not like another business.
  const place = firstPlace(text);
  const ambiguous = !place && !hasFirmProduct(text);
  if (ambiguous) {
    if (OTHER_BUSINESS.test(text)) return false;
    // The caller's direction already said the money left the account, and the
    // line names the firm, so a plain "Withdrawal to Fidelity" is enough.
    if (direction === "out") return true;
    return TRANSFER_READING.test(text);
  }
  // An account word with no firm named — "BROKERAGE TRANSFER", "INVESTMENT
  // ACCOUNT" — has to read like money into the account. A caller that has
  // already said the money left counts the bare word too.
  if (!place && !hasFirmProduct(text) && !ambiguousPlace(text)) {
    return direction === "out" || TRANSFER_READING.test(text);
  }
  return true;
}

/** The brokerage a description names, for a caption, or "". */
export function investmentName(description) {
  const text = upper(description);
  const place = firstPlace(text);
  if (place) return titleCase(place);
  for (const phrase of FIRM_PRODUCT_PHRASES) {
    if (text.includes(phrase)) return titleCase(phrase);
  }
  const ambiguous = ambiguousPlace(text);
  if (ambiguous) return titleCase(ambiguous);
  return "";
}

function titleCase(value) {
  const text = value
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    // Names that are initials, acronyms or brands rather than words.
    .replace(/\b(E|M1|Td|Jp|Ibkr)\b/g, (word) => word.toUpperCase());
  // A brand that spells itself in capitals, and the two dotted names.
  return text
    .replace(/\bSofi\b/g, "SoFi")
    .replace(/\bT\. Rowe\b/g, "T. Rowe")
    .replace(/\bCrypto\.Com\b/g, "Crypto.com")
    .replace(/\bPublic\.Com\b/g, "Public.com");
}
