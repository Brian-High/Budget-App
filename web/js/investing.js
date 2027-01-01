/** Money moved into an investment account, and the words that give it away.
 *
 * A brokerage transfer is neither spending nor a move between two accounts the
 * app can see: the money left the checking account and went somewhere the app
 * has no statement for. Counted as spending it would say the visitor spent
 * their savings; left out entirely it would vanish. So it is its own flow,
 * ``investing``, and the cash flow view treats it as money kept rather than
 * money spent.
 *
 * Detection is deliberately narrow. A word has to mean a place to invest:
 * "FIDELITY INVESTMENTS", "VANGUARD BUY", "ROBINHOOD", "COINBASE", "ROTH IRA
 * CONTRIBUTION". Three traps the tests pin:
 *
 *   - "FIDELITY" alone is also an insurance company and a title company, so it
 *     only counts when the line also reads like a transfer into an account.
 *   - money *arriving* from a brokerage is a withdrawal, not a contribution.
 *     That is money coming back, and the caller only asks about money going out.
 *   - a broker's own fee, or a sale, is not money invested.
 *
 * Pure data, no DOM. Mirrors investing.py.
 */

/** A place whose name alone means investing. */
const INVESTING_PLACES = [
  "ROBINHOOD",
  "FIDELITY INVESTMENTS",
  "FIDELITY BROKERAGE",
  "VANGUARD",
  "CHARLES SCHWAB",
  "SCHWAB",
  "E*TRADE",
  "ETRADE",
  "E TRADE",
  "WEBULL",
  "BETTERMENT",
  "WEALTHFRONT",
  "ACORNS",
  "STASH",
  "M1 FINANCE",
  "COINBASE",
  "KRAKEN",
  "BINANCE",
  "MERRILL",
  "TD AMERITRADE",
  "AMERITRADE",
  "INTERACTIVE BROKERS",
  "SOFI INVEST",
  "PUBLIC.COM",
];

/**
 * A firm that also sells something else, so its name has to be paired with a
 * transfer reading. "FIDELITY" is an insurer and a title company too.
 */
const INVESTING_PLACES_NEEDING_CONTEXT = ["FIDELITY"];

/** Words that mean an account rather than a shop. */
const INVESTING_ACCOUNT_WORDS =
  /\b(BROKERAGE|INVESTMENT|INVESTMENTS|INVESTING|IRA|ROTH|401K|401\(K\)|403B|BROKER|TRADING|SECURITIES|MUTUAL FUND|ETF)\b/;

/** The words a contribution reads with: a transfer into, not a purchase from. */
const TRANSFER_READING =
  /\b(TRANSFER|XFER|CONTRIBUTION|CONTRIB|DEPOSIT|BUY|PURCHASE|ACH|AUTOMATIC|AUTO|ONLINE|RECURRING|INVEST)\b/;

/** Selling, withdrawing or collecting a dividend is money coming back. */
const COMING_BACK = /\b(SELL|SALE|WITHDRAWAL|WITHDRAW|REDEMPTION|DIVIDEND|INTEREST)\b/;

/** A broker's fee is a cost, not money invested. */
const BROKER_FEE = /\b(FEE|FEES|COMMISSION)\b/;

function upper(value) {
  return String(value ?? "").toUpperCase().replace(/\s+/g, " ").trim();
}

function patternFor(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A word boundary either side, so "STASH" does not match "STASHHOUSE" and
  // "MERRILL" does not match a street name.
  return new RegExp(`(^|[^A-Z0-9])${escaped}($|[^A-Z0-9])`);
}

const PLACE_PATTERNS = INVESTING_PLACES.map((name) => [name, patternFor(name)]);
const CONTEXT_PATTERNS = INVESTING_PLACES_NEEDING_CONTEXT.map((name) => [name, patternFor(name)]);

function firstPlace(text) {
  for (const [name, pattern] of PLACE_PATTERNS) {
    if (pattern.test(text)) return name;
  }
  return "";
}

/**
 * True when a description names a brokerage, a retirement account or a robo
 * account and reads like money going in rather than coming out.
 *
 * Direction is the caller's job: this asks only what the line says.
 */
export function looksLikeInvestment(description) {
  const text = upper(description);
  if (!text) return false;
  if (COMING_BACK.test(text) || BROKER_FEE.test(text)) return false;
  if (firstPlace(text)) return true;
  // A firm that also sells insurance has to read like a transfer into an
  // account: "FIDELITY INSURANCE PREMIUM" is a bill, not a contribution.
  if (CONTEXT_PATTERNS.some(([, pattern]) => pattern.test(text))) {
    return TRANSFER_READING.test(text) && !/\bINSURANCE\b/.test(text);
  }
  // An account word with no firm named: "BROKERAGE TRANSFER", "ROTH IRA
  // CONTRIBUTION".
  return INVESTING_ACCOUNT_WORDS.test(text);
}

/** The brokerage a description names, for a caption, or "". */
export function investmentName(description) {
  const text = upper(description);
  const place = firstPlace(text);
  if (place) return titleCase(place);
  if (CONTEXT_PATTERNS.some(([, pattern]) => pattern.test(text))) return "Fidelity";
  return "";
}

function titleCase(value) {
  return value
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .replace(/\b(E|M1|Td|Jp)\b/g, (word) => word.toUpperCase());
}
