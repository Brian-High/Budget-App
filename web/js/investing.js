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
/**
 * A place whose name alone means investing.
 *
 * These are specific enough that no other business shares them: a line naming
 * one of these is money going into a brokerage.
 */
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
  "M1 FINANCE",
  "COINBASE",
  "KRAKEN",
  "BINANCE",
  "TD AMERITRADE",
  "AMERITRADE",
  "INTERACTIVE BROKERS",
  "SOFI INVEST",
  "PUBLIC.COM",
  "MERRILL LYNCH",
  "MERRILL EDGE",
];

/**
 * Firms whose name is also an ordinary word, a surname or another business, so
 * it has to be paired with a transfer reading. "FIDELITY" is an insurer and a
 * title company, "STASH" is a hotel's name, "MERRILL" is a street, "ACORNS" a
 * café.
 */
const INVESTING_PLACES_NEEDING_CONTEXT = ["FIDELITY", "STASH", "MERRILL", "ACORNS"];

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

/** Other businesses a firm's name also belongs to, so the line is not a broker. */
const OTHER_BUSINESS = /\b(INSURANCE|PREMIUM|HOTEL|MOTEL|INN|CAFE|COFFEE|RESTAURANT|DINER|TITLE|ESCROW)\b/;

function upper(value) {
  return String(value ?? "").toUpperCase().replace(/\s+/g, " ").trim();
}

function patternFor(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Alphanumerics either side are what make a match a different word, so
  // "STASH" does not match "STASHHOUSE". A space is a boundary, which is why an
  // ambiguous single word also needs a transfer reading before it counts.
  return new RegExp(`(?<![A-Z0-9])${escaped}(?![A-Z0-9])`);
}

const PLACE_PATTERNS = INVESTING_PLACES.map((name) => [name, patternFor(name)]);
// A firm whose name is also an ordinary word, tested only when no specific
// business of that firm is named: "FIDELITY INVESTMENTS" is a broker, while a
// bare "FIDELITY" could be the insurer.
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

  // A specific business of an ambiguous firm is that business: "FIDELITY
  // INVESTMENTS" is a broker even though "FIDELITY" alone might be an insurer.
  const place = firstPlace(text);
  const ambiguous = !place && Boolean(ambiguousPlace(text));
  if (ambiguous) {
    // "FIDELITY INSURANCE PREMIUM" is a bill, "THE STASH HOTEL" is a room, and
    // "MERRILL STREET CAFE" is a street. Only a transfer reading makes an
    // ambiguous name a contribution.
    if (OTHER_BUSINESS.test(text)) return false;
    return TRANSFER_READING.test(text) && !OTHER_BUSINESS.test(text);
  }
  if (place) return true;
  // An account word with no firm named: "BROKERAGE TRANSFER", "ROTH IRA
  // CONTRIBUTION".
  return INVESTING_ACCOUNT_WORDS.test(text);
}

/** The brokerage a description names, for a caption, or "". */
export function investmentName(description) {
  const text = upper(description);
  const place = firstPlace(text);
  if (place) return titleCase(place);
  const ambiguous = ambiguousPlace(text);
  if (ambiguous) return titleCase(ambiguous);
  return "";
}

function titleCase(value) {
  return value
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .replace(/\b(E|M1|Td|Jp)\b/g, (word) => word.toUpperCase());
}
