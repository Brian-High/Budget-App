/** What a transaction *is*: spending, income, a refund, or a transfer.
 *
 * Until now a row's meaning came from its sign and a guess at its description,
 * spread across the analyzer, the charts and a prompt. That worked while every
 * statement was a card's: a card's positive rows are purchases and its negative
 * rows are payments or refunds, and the prompt asked about the payments.
 *
 * A bank account breaks that. A checking account's rows are rent, payroll, a
 * card payment and a move to savings, and the sign alone cannot tell the
 * difference between paying a card and paying a landlord.
 *
 * So every row gets a flow:
 *
 *   spending  money going to someone else
 *   income    money arriving that is not a refund (payroll, interest, deposits)
 *   refund    a merchant giving money back
 *   transfer  money moving between the owner's own accounts
 *   investing money moved into a brokerage or a retirement account
 *
 * A flow is decided in two passes. First from the row itself: its direction, its
 * sign, and its description. Then from what the statements show *together*: a
 * bank outflow that matches a card's "payment received" credit is a transfer on
 * both sides, and so is a move between two uploaded accounts. That second pass
 * is what stops a card payment being counted as spending at the bank and again
 * as nothing on the card.
 *
 * A flow never overrides a visitor's decision. ``decisions.js`` owns that, and
 * the sheet's "This is a transfer" and "This is income" are stored there.
 *
 * Pure data, no DOM. Mirrors flow.py.
 */

import { BANK, IN, OUT, isBankRow } from "./bank_accounts.js";
import { looksLikeInvestment } from "./investing.js";
import { looksLikePayment } from "./payments.js";

export const SPENDING = "spending";
export const INCOME = "income";
export const REFUND = "refund";
export const TRANSFER = "transfer";
export const INVESTING = "investing";
/** Money someone sent back for something the visitor paid for. */
export const REPAYMENT = "repayment";
export const FLOW_KINDS = [SPENDING, INCOME, REFUND, TRANSFER, INVESTING, REPAYMENT];

export const FLOW_LABELS = {
  [SPENDING]: "Spending",
  [INCOME]: "Income",
  [REFUND]: "Refund",
  [TRANSFER]: "Transfer",
  [INVESTING]: "Investing",
  [REPAYMENT]: "Repayment",
};

/** How far apart two sides of one transfer may be posted, in days. */
export const MATCH_WINDOW_DAYS = 5;

/** The bucket an unmatched bank-side card payment is counted under. */
export const UNMATCHED_PAYMENT_CATEGORY = "Card payment (no statement)";

/** Issuers a bank line can name, and the card names they stand for. */
const ISSUER_WORDS = [
  ["CAPITAL ONE", ["capital one", "quicksilver", "journey", "venture", "savor"]],
  ["CAPITALONE", ["capital one", "quicksilver", "journey", "venture", "savor"]],
  ["DISCOVER", ["discover"]],
  ["AMEX", ["amex", "american express"]],
  ["AMERICAN EXPRESS", ["amex", "american express"]],
  ["CHASE", ["chase", "sapphire", "freedom"]],
  ["CITI", ["citi"]],
  ["BARCLAYS", ["barclays"]],
  ["SYNCHRONY", ["synchrony"]],
  ["WELLS FARGO", ["wells fargo"]],
  ["BANK OF AMERICA", ["bank of america"]],
];

/** A line that names a move between the owner's own accounts. */
const OWN_ACCOUNT_MOVE =
  /\bTRANSFER\b|\bXFER\b|\bONLINE BANKING\b|\bMOBILE BANKING\b|\bTO SAVINGS\b|\bFROM SAVINGS\b|\bTO CHECKING\b|\bFROM CHECKING\b/;

/** Money arriving that is a paycheque or interest rather than a refund. */
const INCOME_WORDS =
  /\b(DIRECT DEP|DIR DEP|PAYROLL|SALARY|PAYCHECK|WAGES|INTEREST|DIVIDEND|TAX REFUND|IRS|STATE REFUND|PENSION|ANNUITY|SOC SEC|SOCIAL SECURITY|BENEFIT)\b/;

/** A merchant handing money back. */
const REFUND_WORDS = /\b(REFUND|RETURN|REVERSAL|CREDIT ADJUSTMENT|REIMBURS\w*|CHARGEBACK)\b/;

/** A payment word, for a line that already names an issuer. */
const PAYMENT_WORD = /\b(PAYMENT|PYMT|EPAYMENT|PMT|AUTOPAY|AUTO PAY)\b/;

function upper(value) {
  return String(value ?? "").toUpperCase().replace(/\s+/g, " ").trim();
}

/** The issuers a description names, as lowercase card-name hints. */
export function issuerHints(description) {
  const text = upper(description);
  const hints = new Set();
  for (const [needle, names] of ISSUER_WORDS) {
    if (text.includes(needle)) names.forEach((name) => hints.add(name));
  }
  return [...hints];
}

/**
 * True when a line reads like a payment to a card rather than a bill.
 *
 * Two things must line up. A line that names an issuer *and* a payment word is a
 * card payment ("CAPITAL ONE CARD PAYMENT", "AMEX EPAYMENT"). A line with no
 * issuer has to read like one through ``looksLikePayment`` from the card side,
 * which already knows that "RENT PAYMENT" and "WATER BILL PAYMENT" are bills and
 * that "VENMO PAYMENT TO MARCUS" is money to a person, not to a card.
 *
 * A move between the owner's own accounts is never a card payment, however it is
 * worded: "ONLINE BANKING TRANSFER TO CHECKING" reads like a payment to the
 * card-side rule, and it is not one.
 */
export function looksLikeCardPayment(description) {
  const text = upper(description);
  if (!text) return false;
  if (looksLikeOwnAccountMove(text)) return false;
  // A merchant refund, a paycheque or an interest payment is never a card
  // payment, however the word "payment" appears in it.
  if (REFUND_WORDS.test(text) || INCOME_WORDS.test(text)) return false;
  if (issuerHints(text).length) return PAYMENT_WORD.test(text);
  return looksLikePayment(text);
}

/** True when a line names a move between the owner's own accounts. */
export function looksLikeOwnAccountMove(description) {
  return OWN_ACCOUNT_MOVE.test(upper(description));
}

/** True when money arriving reads like income rather than a merchant refund. */
export function looksLikeIncome(description) {
  const text = upper(description);
  if (!text) return false;
  if (REFUND_WORDS.test(text)) return false;
  return INCOME_WORDS.test(text);
}

/**
 * The flow a row's own text and direction imply, before any matching.
 *
 * Card rows: a positive amount is spending, a negative one is a refund unless
 * the line reads like a payment to the card, which is a transfer from an
 * account the visitor may not have uploaded. A card payment credit is never
 * spending — it is the other half of a payment the bank already shows.
 *
 * Bank rows: an inflow is income when it says so, a refund when it says so, and
 * otherwise income too, because money arriving in a checking account from a
 * merchant is rare and money arriving from an employer is not. An outflow is a
 * transfer when it moves between the owner's accounts, a transfer when it pays
 * a card, investing when it goes to a brokerage, and spending otherwise — rent,
 * utilities, a Venmo send, a cheque.
 *
 * @param {object} row  a parsed transaction
 * @returns {{kind: string, reason: string}}
 */
export function flowFromRow(row) {
  const amount = Number(row?.amount);
  const direction = String(row?.direction ?? "");
  const description = row?.description ?? "";
  const bank = isBankRow(row);
  const outgoing = direction ? direction === OUT : amount > 0;
  const incoming = direction ? direction === IN : amount < 0;

  if (bank) {
    if (incoming) {
      if (looksLikeCardPayment(description)) return { kind: TRANSFER, reason: "card payment received" };
      if (looksLikeOwnAccountMove(description)) return { kind: TRANSFER, reason: "own account move" };
      if (looksLikeIncome(description)) return { kind: INCOME, reason: "income" };
      if (REFUND_WORDS.test(upper(description))) return { kind: REFUND, reason: "merchant refund" };
      // Interest and small credits land here too; income is the honest default
      // for money arriving in an account nobody paid into.
      return { kind: INCOME, reason: "money in" };
    }
    if (looksLikeCardPayment(description)) return { kind: TRANSFER, reason: "card payment sent" };
    if (looksLikeOwnAccountMove(description)) return { kind: TRANSFER, reason: "own account move" };
    // Money leaving for a brokerage is not a bill and not a move between two
    // accounts the app can see, so it gets its own kind. The direction comes
    // from the row, never from the description: a bank writes "Withdrawal to
    // ROBINHOOD" for a contribution, where "withdrawal" means the money left
    // checking.
    if (looksLikeInvestment(description, { direction: OUT })) {
      return { kind: INVESTING, reason: "money invested" };
    }
    return { kind: SPENDING, reason: "money out" };
  }

  // Card rows.
  if (incoming) {
    if (looksLikePayment(description) || looksLikeCardPayment(description)) {
      return { kind: TRANSFER, reason: "card payment received" };
    }
    return { kind: REFUND, reason: "merchant refund" };
  }
  if (outgoing) return { kind: SPENDING, reason: "purchase" };
  return { kind: SPENDING, reason: "zero" };
}

function dayNumber(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? "").trim());
  if (!match) return null;
  return Math.round(Date.UTC(+match[1], +match[2] - 1, +match[3]) / 86400000);
}

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.abs(n).toFixed(2) : "";
}

/**
 * The identity of one row, for the flow map and for linking pairs.
 *
 * ``tx_id`` when the app has assigned one. The fallback is the row's whole
 * identity — date, amount, description, account — because a description and a
 * date alone are not unique: the sample has a CHIPOTLE charge on the checking
 * account and another on the Journey card the same day, and a key without the
 * amount and the card would merge them into one flow.
 */
export function rowFlowKey(row) {
  if (row?.tx_id) return row.tx_id;
  return [
    String(row?.transaction_date ?? "").slice(0, 10),
    Number(row?.amount ?? 0).toFixed(2),
    String(row?.description ?? ""),
    String(row?.card ?? ""),
    String(row?.account_kind ?? ""),
  ].join("\u0001");
}

/**
 * A key for one row that is unique even without a ``tx_id``.
 *
 * A description alone is not unique — twelve "DISCOVER PAYMENT" rows in a year —
 * so a row with no id would otherwise claim one match and block the other
 * eleven. The index in the input is the tie-break of last resort.
 */
function rowKey(row, index) {
  if (row?.tx_id) return `id:${row.tx_id}`;
  return `row:${index}:${row?.transaction_date ?? ""}:${row?.description ?? ""}:${row?.amount ?? ""}`;
}

/** Lowercase account names a card row could belong to, for issuer hints. */
function cardNames(row) {
  return [String(row?.card ?? "").toLowerCase(), ...issuerHints(row?.description)].filter(Boolean);
}

/** True when a bank line's issuer hints name this card's account. */
function issuerAgrees(bankRow, cardRow) {
  const hints = issuerHints(bankRow?.description);
  if (!hints.length) return false;
  const names = cardNames(cardRow);
  return hints.some((hint) => names.some((name) => name.includes(hint) || hint.includes(name)));
}

/**
 * Pair a bank outflow with a card credit of the same amount within a few days.
 *
 * Both sides must already be transfers by their own description — the bank line
 * must read like a card payment, and the card line like a payment received — so
 * a coincidence of amount alone never links a purchase to a deposit.
 *
 * Candidates are scored: the same amount is required, the dates must be within
 * ``MATCH_WINDOW_DAYS``, and a matching issuer name breaks a tie. Each row pairs
 * at most once, and the closest pair wins, so three $500 payments to one card
 * cannot all claim the same credit.
 *
 * @returns {Array<{bank: object, card: object, days: number, hinted: boolean}>}
 */
export function matchCardPayments(rows, { windowDays = MATCH_WINDOW_DAYS } = {}) {
  const bankSide = [];
  const cardSide = [];
  for (const row of rows || []) {
    const flow = flowFromRow(row);
    if (flow.kind !== TRANSFER) continue;
    if (isBankRow(row)) {
      if (String(row.direction ?? "") === OUT || Number(row.amount) > 0) bankSide.push(row);
    } else if (Number(row.amount) < 0) {
      cardSide.push(row);
    }
  }

  const candidates = [];
  bankSide.forEach((bank, bankIndex) => {
    const amount = money(bank.amount);
    const bankDay = dayNumber(bank.transaction_date);
    if (!amount || bankDay == null) return;
    cardSide.forEach((card, cardIndex) => {
      if (money(card.amount) !== amount) return;
      const cardDay = dayNumber(card.transaction_date);
      if (cardDay == null) return;
      const days = Math.abs(cardDay - bankDay);
      if (days > windowDays) return;
      const hinted = issuerAgrees(bank, card);
      candidates.push({ bank, card, days, hinted, bankKey: rowKey(bank, bankIndex), cardKey: rowKey(card, cardIndex) });
    });
  });

  // Closest first, then a named issuer, then the earlier bank row, so the
  // result does not depend on the order files happened to be picked in.
  candidates.sort(
    (a, b) =>
      a.days - b.days ||
      Number(b.hinted) - Number(a.hinted) ||
      String(a.bank.transaction_date).localeCompare(String(b.bank.transaction_date)) ||
      String(a.bank.tx_id || "").localeCompare(String(b.bank.tx_id || "")),
  );

  const usedBank = new Set();
  const usedCard = new Set();
  const pairs = [];
  for (const candidate of candidates) {
    if (usedBank.has(candidate.bankKey) || usedCard.has(candidate.cardKey)) continue;
    usedBank.add(candidate.bankKey);
    usedCard.add(candidate.cardKey);
    pairs.push(candidate);
  }
  return pairs;
}

/**
 * Pair a move out of one uploaded account with the matching move into another.
 *
 * Both rows have to read like a transfer between the owner's accounts, have the
 * same amount, and sit within the window. A move to savings the visitor has not
 * uploaded stays a transfer with no partner, which is still correct: it left the
 * account the charts cover, so it is not spending.
 */
export function matchAccountTransfers(rows, { windowDays = MATCH_WINDOW_DAYS, exclude = [] } = {}) {
  const skip = new Set(exclude.map((row) => row?.tx_id).filter(Boolean));
  const bankRows = (rows || []).filter(
    (row) => isBankRow(row) && flowFromRow(row).kind === TRANSFER && !skip.has(row.tx_id),
  );
  const outs = bankRows.filter((row) => String(row.direction ?? "") === OUT || Number(row.amount) > 0);
  const ins = bankRows.filter((row) => String(row.direction ?? "") === IN || Number(row.amount) < 0);

  const candidates = [];
  outs.forEach((out, outIndex) => {
    if (!looksLikeOwnAccountMove(out.description)) return;
    const amount = money(out.amount);
    const outDay = dayNumber(out.transaction_date);
    if (!amount || outDay == null) return;
    ins.forEach((into, inIndex) => {
      if (String(into.card) === String(out.card)) return;
      if (money(into.amount) !== amount) return;
      const inDay = dayNumber(into.transaction_date);
      if (inDay == null) return;
      const days = Math.abs(inDay - outDay);
      if (days > windowDays) return;
      candidates.push({ out, into, days, outKey: rowKey(out, outIndex), inKey: rowKey(into, inIndex) });
    });
  });

  candidates.sort(
    (a, b) =>
      a.days - b.days ||
      String(a.out.transaction_date).localeCompare(String(b.out.transaction_date)) ||
      String(a.out.tx_id || "").localeCompare(String(b.out.tx_id || "")),
  );

  const usedOut = new Set();
  const usedIn = new Set();
  const pairs = [];
  for (const candidate of candidates) {
    if (usedOut.has(candidate.outKey) || usedIn.has(candidate.inKey)) continue;
    usedOut.add(candidate.outKey);
    usedIn.add(candidate.inKey);
    pairs.push(candidate);
  }
  return pairs;
}

/**
 * Every row's flow, plus the pairs that made two rows a transfer.
 *
 * ``decisions`` may override a row's flow ("This is income" in the sheet). A
 * decision wins over both passes, so a visitor can always correct the guess, and
 * an overridden row takes no part in matching.
 *
 * @param {object} options
 * @param {Array} options.rows  numbered transactions (``tx_id`` assigned)
 * @param {object} [options.decisions]  the visitor's decisions
 * @param {Function} [options.flowFor]  (row) -> "spending"|"income"|"refund"|"transfer"|"" override
 * @returns {{flows: Map<string, object>, pairs: Array, unmatchedPayments: Array, counts: object}}
 */
export function buildFlowModel({ rows = [], decisions = null, flowFor = null, repaymentFor = null } = {}) {
  const decided = (row) => {
    const fromDecision = flowFor ? String(flowFor(row) || "") : "";
    return FLOW_KINDS.includes(fromDecision) ? fromDecision : "";
  };

  // Rows the visitor has settled take no part in matching: their answer is final.
  // A repayment is settled too — it is money coming back, not the other half of
  // a transfer, so letting the matcher claim it would undo the visitor's answer.
  const open = [];
  const flows = new Map();
  for (const row of rows) {
    const override = decided(row);
    if (override) {
      const target = override === REPAYMENT && repaymentFor ? String(repaymentFor(row) || "") : "";
      flows.set(rowFlowKey(row), {
        kind: override,
        reason: "your choice",
        decided: true,
        // Which category the money is coming back for. Every total reads this
        // to know what to reduce; a repayment with no target reduces nothing.
        repaymentFor: target,
      });
    } else {
      open.push(row);
    }
  }

  const cardPairs = matchCardPayments(open);
  // A bank row that already paid a card is not offered to the account-to-account
  // matcher, so one payment cannot be linked twice.
  const accountPairs = matchAccountTransfers(open, {
    exclude: cardPairs.map((pair) => pair.bank),
  });

  const pairFor = new Map();
  for (const pair of cardPairs) {
    const bankKey = rowFlowKey(pair.bank);
    const cardKey = rowFlowKey(pair.card);
    pairFor.set(bankKey, { with: pair.card, kind: "card", days: pair.days });
    pairFor.set(cardKey, { with: pair.bank, kind: "card", days: pair.days });
  }
  for (const pair of accountPairs) {
    const outKey = rowFlowKey(pair.out);
    const inKey = rowFlowKey(pair.into);
    pairFor.set(outKey, { with: pair.into, kind: "account", days: pair.days });
    pairFor.set(inKey, { with: pair.out, kind: "account", days: pair.days });
  }

  for (const row of open) {
    const key = rowFlowKey(row);
    const own = flowFromRow(row);
    const paired = pairFor.get(key);
    if (paired) {
      flows.set(key, { kind: TRANSFER, reason: `matched ${paired.kind === "card" ? "card payment" : "account transfer"}`, matched: true, days: paired.days });
      continue;
    }
    flows.set(key, { ...own, matched: false });
  }

  // A bank outflow that reads like a card payment but found no card credit is
  // still a payment the visitor made, so it counts as spending — as one lump
  // under its own bucket, with a hint at which statements would explain it.
  // The card side of a payment that found no bank row stays not-spending: the
  // card already shows what the money bought.
  const unmatchedPayments = [];
  for (const row of open) {
    const key = rowFlowKey(row);
    const flow = flows.get(key);
    if (!flow || flow.matched) continue;
    if (!isBankRow(row)) continue;
    if (flow.kind !== TRANSFER) continue;
    if (!looksLikeCardPayment(row.description)) continue;
    const hints = issuerHints(row.description);
    const hint = hints.length
      ? `Upload your ${hints[0].replace(/\b\w/g, (ch) => ch.toUpperCase())} statements to see what this was`
      : "Upload the card's statements to see what this was";
    flows.set(key, {
      kind: SPENDING,
      reason: "card payment with no statement",
      matched: false,
      unmatchedPayment: true,
      category: UNMATCHED_PAYMENT_CATEGORY,
      hint,
    });
    unmatchedPayments.push({ row, hints, category: UNMATCHED_PAYMENT_CATEGORY, hint });
  }

  const counts = { spending: 0, income: 0, refund: 0, transfer: 0, investing: 0, repayment: 0, matched: 0, unmatched: 0 };
  for (const flow of flows.values()) {
    counts[flow.kind] = (counts[flow.kind] || 0) + 1;
    if (flow.matched) counts.matched += 1;
  }
  counts.unmatched = unmatchedPayments.length;

  return {
    flows,
    pairs: [
      ...cardPairs.map((pair) => ({ kind: "card", ...pair })),
      ...accountPairs.map((pair) => ({ kind: "account", ...pair })),
    ],
    unmatchedPayments,
    counts,
  };
}

/** The flow of one row, from a model, by its ``tx_id``. */
export function flowForRow(model, row) {
  if (!model || !row) return null;
  return model.flows.get(rowFlowKey(row)) || null;
}
