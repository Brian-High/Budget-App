/** Cash flow: what came in, what went out, and what was left.
 *
 * Spending mode answers "where does my money go". Cash flow answers a different
 * question: "did I keep any of it". The two differ in four ways, and each one
 * is a decision this module makes explicitly:
 *
 *   - Transfers never appear. A payment to a card and the move to savings are
 *     the owner's own money changing place, so counting either would invent
 *     income or spending that did not happen.
 *   - A merchant refund is money in. It is the shop handing money back, and a
 *     month where you returned a $200 coat and bought nothing else should not
 *     read as $200 of spending.
 *   - A card payment with no statement behind it is money out, because it left
 *     the account and nothing else explains it.
 *   - Money moved into a brokerage is its own piece of money out, shown beside
 *     the spending rather than inside it, and it counts as money kept: it is
 *     still the visitor's, just somewhere else. That is what makes the savings
 *     rate say "you kept 18%" instead of punishing them for saving.
 *
 * Pure data, no DOM. Mirrors cash_flow.py.
 */

import { BANK, isBankRow } from "./bank_accounts.js";
import { INCOME, INVESTING, REFUND, REPAYMENT, SPENDING, TRANSFER, flowForRow } from "./flow.js";
import { INVESTING_CATEGORY, normalizeCategory } from "./plot_categories.js";

export const IN = "in";
export const OUT = "out";
export const INVESTED = "invested";

/** What the two halves of the chart are called. */
export const SIDE_LABELS = { [IN]: "Money in", [OUT]: "Money out" };

/**
 * The side of the cash flow a row belongs on, or "" when it is neither.
 *
 * Transfers are excluded entirely — that is the whole point of the mode — and
 * so is any row whose flow is missing (a caller that passed raw rows), because
 * guessing would be worse than leaving it out.
 *
 * A repayment is money in by its sign, but it belongs on the **out** side: it
 * is someone paying back a bill the visitor already paid, so counting it as
 * income would inflate both sides and make the savings rate say the visitor
 * kept money they only got back. It comes off the out side instead, which is
 * where the bill it repays already is.
 */
export function cashSide(flow) {
  if (!flow) return "";
  if (flow.kind === TRANSFER) return "";
  if (flow.kind === REPAYMENT) return OUT;
  if (flow.kind === INCOME || flow.kind === REFUND) return IN;
  if (flow.kind === SPENDING) return OUT;
  // Investing is money out of the account, but it gets its own piece of the
  // chart rather than joining the spending.
  if (flow.kind === INVESTING) return INVESTED;
  return "";
}

/** The signed contribution of a row to the month's net: in is positive. */
export function signedAmount(row, flow) {
  const side = cashSide(flow);
  if (!side) return 0;
  const amount = Math.abs(Number(row?.amount) || 0);
  if (flow?.kind === REPAYMENT) return amount;
  return side === IN ? amount : -amount;
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function monthOf(iso) {
  const raw = String(iso ?? "").slice(0, 7);
  return /^\d{4}-\d{2}$/.test(raw) ? raw : "";
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function monthName(ym) {
  const [year, month] = String(ym).split("-");
  const name = MONTH_NAMES[Number(month) - 1];
  return name ? `${name} ${year}` : String(ym);
}

export function shortMonth(ym) {
  const month = Number(String(ym).split("-")[1]);
  return MONTH_SHORT[month - 1] || String(ym);
}

/** A label a person reads: "5 months", "1 month". */
export function monthCountLabel(count) {
  return `${count} ${count === 1 ? "month" : "months"}`;
}

/**
 * True when this set of rows contains a bank account at all.
 *
 * Cash flow needs one: a card statement alone shows where money went, never
 * where it came from, so the mode has nothing to put on the "in" side.
 */
export function hasBankAccount(rows) {
  return (rows || []).some((row) => isBankRow(row) || String(row?.account_kind ?? "") === BANK);
}

/** Contiguous months from the first to the last, so a quiet month is a gap. */
function contiguous(first, last) {
  if (!first || !last || last < first) return [];
  const months = [];
  let [year, month] = first.split("-").map(Number);
  const [endYear, endMonth] = last.split("-").map(Number);
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${pad(month)}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

function dateInRange(row, dateRange) {
  if (!dateRange) return true;
  return dateRange.containsIso(row.transaction_date);
}

/**
 * Build the cash flow picture.
 *
 * @param {object} options
 * @param {Array} options.rows  numbered transactions (``tx_id`` assigned)
 * @param {object} options.flows  the flow model
 * @param {object} [options.dateRange]  the visitor's range
 * @param {Set|Array} [options.accounts]  accounts to include; null means all
 * @param {Function} [options.isOff]  (category) -> true when switched off
 * @param {Function} [options.categoryFor]  (row) -> the display category, so a
 *   raw bank label ("Merchandise-Sporting Goods") reads like a card's
 *   ("Merchandise") and the switches match
 * @param {string|null} [options.month]  the month to expand
 * @param {boolean} [options.investingInSpending]  count money invested as
 *   money spent instead of money kept. Off by default: the Investing switch.
 * @returns {object} the model the view draws
 */
export function buildCashFlowModel({
  rows = [],
  flows = null,
  dateRange = null,
  accounts = null,
  isOff = null,
  categoryFor = null,
  month = null,
  investingInSpending = false,
} = {}) {
  // One display category per row, so the switches and the grouping agree with
  // the rest of the app rather than inventing a second vocabulary.
  const shown = (row) =>
    categoryFor ? String(categoryFor(row) || "").trim() : normalizeCategory(row?.category);
  const keep = accounts ? new Set(accounts) : null;
  const byMonth = new Map();
  const counted = [];

  for (const row of rows) {
    const account = String(row?.card || "").trim();
    if (!account) continue;
    if (keep && !keep.has(account)) continue;
    const flow = flowForRow(flows, row);
    let side = cashSide(flow);
    // A row the visitor filed as a spending category is spending, whatever the
    // detection read: their answer is the most specific thing there is. A row
    // they filed as Investing is money invested. Only a row with no answer of
    // its own takes the flow's reading. "Uncategorized" is not an answer.
    const category = shown(row);
    const filed = Boolean(category) && category !== INVESTING_CATEGORY && category !== "Uncategorized";
    if (side === INVESTED && filed) side = OUT;
    if (category === INVESTING_CATEGORY && side !== IN) side = INVESTED;
    if (!side) continue;
    const ym = monthOf(row.transaction_date);
    if (!ym) continue;
    if (!dateInRange(row, dateRange)) continue;
    // With the Investing switch on, money moved into a brokerage is counted as
    // money spent rather than money kept, so the out side matches the spending
    // charts when the visitor asks it to.
    if (side === INVESTED && investingInSpending) side = OUT;
    // A switched-off category is out of the totals everywhere else, so it is out
    // here too. One-offs starts off, which keeps the mode consistent with the
    // rest of the app rather than quietly counting what the charts do not. The
    // investing rows have already been moved to the out side by the line above,
    // so the Investing switch is not asked about them twice.
    if (side !== INVESTED && isOff && isOff(category)) continue;

    const amount = Math.abs(Number(row.amount) || 0);
    if (!amount) continue;

    const entry = byMonth.get(ym) || {
      month: ym,
      in: 0,
      out: 0,
      invested: 0,
      inCount: 0,
      outCount: 0,
      investedCount: 0,
      refundIn: 0,
      repaidOut: 0,
      rows: [],
    };
    if (side === IN) {
      entry.in += amount;
      entry.inCount += 1;
      if (flow.kind === REFUND) entry.refundIn += amount;
    } else if (side === INVESTED) {
      entry.invested += amount;
      entry.investedCount += 1;
    } else if (flow.kind === REPAYMENT) {
      // Money back off a bill, not money spent. Subtracting it from the out side
      // is what keeps both sides honest: the bill is already there at its full
      // amount, and the repayment is the part that turned out not to be the
      // visitor's to pay.
      entry.out -= amount;
      entry.repaidOut += amount;
      entry.outCount += 1;
    } else {
      entry.out += amount;
      entry.outCount += 1;
    }
    entry.rows.push({ row, flow, side, amount, category });
    byMonth.set(ym, entry);
    counted.push({ row, flow, side, amount });
  }

  const seen = [...byMonth.keys()].sort();
  const months = seen.length ? contiguous(seen[0], seen[seen.length - 1]) : [];
  const bars = months.map((ym) => {
    const entry = byMonth.get(ym);
    const income = entry ? entry.in : 0;
    const spending = entry ? entry.out : 0;
    const invested = entry ? entry.invested : 0;
    // Money kept is what did not go to a bill *or* to a brokerage: the money
    // invested is still the visitor's, so it stays on the kept side.
    const kept = income - spending;
    return {
      month: ym,
      label: monthName(ym),
      short: shortMonth(ym),
      in: income,
      out: spending,
      invested,
      net: kept,
      inCount: entry ? entry.inCount : 0,
      outCount: entry ? entry.outCount : 0,
      investedCount: entry ? entry.investedCount : 0,
      refundIn: entry ? entry.refundIn : 0,
      repaidOut: entry ? entry.repaidOut : 0,
      hasData: Boolean(entry),
    };
  });

  const totalIn = bars.reduce((sum, bar) => sum + bar.in, 0);
  const totalOut = bars.reduce((sum, bar) => sum + bar.out, 0);
  const totalInvested = bars.reduce((sum, bar) => sum + bar.invested, 0);
  const net = totalIn - totalOut;
  // The savings rate is net over income, and it is undefined when nothing came
  // in: a month with no income has no rate, not a rate of zero. Money invested
  // is part of the net, which is why it is not subtracted here.
  const savingsRate = totalIn > 0 ? net / totalIn : null;

  const selected = month && byMonth.has(month) ? month : null;
  return {
    months,
    bars,
    selected,
    selectedDetail: selected ? monthDetail(byMonth.get(selected), selected) : null,
    totalIn,
    totalOut,
    totalInvested,
    net,
    savingsRate,
    monthCount: bars.length,
    peak: bars.reduce((max, bar) => Math.max(max, bar.in, bar.out, bar.invested), 0),
    netPeak: bars.reduce((max, bar) => Math.max(max, Math.abs(bar.net)), 0),
    /** Which accounts contributed, for the caption. */
    accounts: [...new Set(counted.map((entry) => String(entry.row.card)))].sort(),
  };
}

/** The income sources and outflow categories behind one month. */
function monthDetail(entry, ym) {
  if (!entry) return null;
  const group = (side) => {
    const byName = new Map();
    for (const item of entry.rows) {
      if (item.side !== side) continue;
      // A repayment is money back against a bill, so it belongs in that bill's
      // group rather than among the income. That is what makes the group read
      // as a net: Rent $1,850 and a $925 repayment are one line at $925.
      const repayment = item.flow?.kind === REPAYMENT ? String(item.flow.repaymentFor || "").trim() : "";
      // Income and investing read by description — the employer, the brokerage —
      // because neither is a spending category. Spending reads by category.
      const name = repayment
        ? repayment
        : side === IN || side === INVESTED
          ? String(item.row.description || "").trim() || (side === IN ? "Money in" : "Invested")
          : item.category || "Uncategorized";
      const bucket = byName.get(name) || { name, amount: 0, rows: [] };
      bucket.amount += repayment ? -item.amount : item.amount;
      bucket.rows.push(item.row);
      byName.set(name, bucket);
    }
    return [...byName.values()].sort((a, b) => b.amount - a.amount);
  };
  return {
    month: ym,
    label: monthName(ym),
    in: entry.in,
    out: entry.out,
    invested: entry.invested,
    net: entry.in - entry.out,
    inSources: group(IN),
    outCategories: group(OUT),
    investedGroups: group(INVESTED),
    rows: entry.rows.map((item) => item.row),
    refundIn: entry.refundIn,
    repaidOut: entry.repaidOut || 0,
  };
}

/**
 * One balance line per bank account, from the statements' own Balance column.
 *
 * The bank's running balance is the truth here: it already accounts for
 * everything on that statement, including rows this app would leave out, so
 * recomputing it from the transactions would drift. The last row of each month
 * is the month-end balance, which is what a balance-over-time line should show.
 *
 * @returns {Array<{name: string, points: Array<{month: string, balance: number}>}>}
 */
export function bankBalances({ rows = [], dateRange = null, accounts = null } = {}) {
  const keep = accounts ? new Set(accounts) : null;
  const perAccount = new Map();
  for (const row of rows) {
    if (!isBankRow(row)) continue;
    const name = String(row.card || "").trim();
    if (!name) continue;
    if (keep && !keep.has(name)) continue;
    if (!dateInRange(row, dateRange)) continue;
    const balance = Number(row.balance);
    if (!Number.isFinite(balance)) continue;
    const ym = monthOf(row.transaction_date);
    if (!ym) continue;
    // The last row of the month carries that month's closing balance, so a
    // later row in the same month replaces an earlier one.
    const key = `${name}\u0001${ym}`;
    const day = String(row.transaction_date).slice(0, 10);
    const existing = perAccount.get(key);
    if (existing && existing.day > day) continue;
    perAccount.set(key, { name, month: ym, day, balance });
  }

  const byAccount = new Map();
  for (const entry of perAccount.values()) {
    if (!byAccount.has(entry.name)) byAccount.set(entry.name, []);
    byAccount.get(entry.name).push({ month: entry.month, balance: entry.balance });
  }
  return [...byAccount.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, points]) => ({
      name,
      points: points.sort((a, b) => a.month.localeCompare(b.month)),
    }));
}
