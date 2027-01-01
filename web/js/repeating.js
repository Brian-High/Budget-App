/** Repeating payments: the same payee, the same amount, the same time of month.
 *
 * The edit sheet can file one charge, or every charge from a merchant. Neither
 * answers the common case. Rent paid through Venmo every month is one payment
 * out of two dozen Venmo sends, so "every charge from Venmo" is wrong, and
 * "this charge" has to be said again every month.
 *
 * A series is that middle answer: one payee, one amount, one day of the month.
 * Detection only ever *proposes* a series — nothing is applied until the visitor
 * taps it — and the rule it saves is declarative (payee, amount range, day
 * window), so it applies to a future upload before there are three months to
 * detect anything from.
 *
 * Two tolerances, on purpose:
 *
 *   - Detection is tight ($5 or 3%). A gas station visited every month with a
 *     different total is not a bill, and a series that lists it is noise.
 *   - The rule it saves is wider ($10 or 5%), so next month's rent going up a
 *     little still lands in the category the visitor chose.
 *
 * Pure data, no DOM. Mirrors repeating.py.
 */

export const MONTHLY = "monthly";
export const BIWEEKLY = "biweekly";
export const ANNUAL = "annual";
export const CADENCES = [MONTHLY, BIWEEKLY, ANNUAL];

/** How far from its usual day a payment may land: a weekend, a bank holiday. */
export const DAY_WINDOW = 4;

/** The same amount, for detection: $5 or 3%, whichever is wider. */
export const SPREAD_SLACK = 5;
export const SPREAD_RATE = 0.03;

/** The same amount, for a saved rule: $10 or 5%, whichever is wider. */
export const RULE_SLACK = 10;
export const RULE_RATE = 0.05;

/** Three months is the fewest that reads as a habit. */
export const MIN_MONTHS = 3;
export const MIN_BIWEEKLY = 4;
export const MIN_ANNUAL = 2;

/** Months present out of the months spanned. Gaps happen; a drought does not. */
export const CONSECUTIVE_RATIO = 0.7;

/** Months where the series charge is the only one of its size, out of its
 * months. A bill happens once a month; a shop you visit four times does not. */
export const DISTINCT_RATIO = 0.7;

/** Of the months with a charge near the series' day, the share the series
 * covers. A bill is the charge that comes back; a shop's is a different one. */
export const DAY_COVERAGE = 0.6;

/** A series worth a line in the list: about $20 a month over the year. */
export const MIN_SHOWN_TOTAL = 240;
export const MIN_SHOWN_AMOUNT = 15;

/** Which way the money goes. A repayment is a series coming *in*. */
export const OUTGOING = "out";
export const INCOMING = "in";

/** The shares a repayment of a bill plausibly is: all of it, or a split. */
export const REPAYMENT_SHARES = [1, 2, 3, 4];

/** How close a suggested repayment has to land to the bill it splits. */
export const SUGGESTION_DAYS = 10;
export const SUGGESTION_TOLERANCE = 0.15;

/* ---------- the payee ---------- */

/** Names that mean the same shop across exports and processors. */
const MERCHANT_ALIASES = {
  "AMZN MKTP": "AMAZON",
  "AMZN MKTP US": "AMAZON",
  "AMAZON MKTP": "AMAZON",
  "AMAZON.COM": "AMAZON",
  "AMAZON MARKETPLACE": "AMAZON",
  WHOLEFDS: "WHOLE FOODS",
  "WHOLEFDS MKT": "WHOLE FOODS",
  "WHOLE FOODS MARKET": "WHOLE FOODS",
  "TRADER JOE'S": "TRADER JOE'S",
};

/** Wallets, where the payee is the wallet and the recipient is the detail.
 *
 * A bank writes the same Venmo send five ways — "VENMO PAYMENT TO MARCUS L",
 * "VENMO *MARCUS", "VENMO PAYMENT 8812" — and the person on the other end is
 * not a merchant. Filing them under one name is what makes "every charge from
 * Venmo" mean something, and it is exactly the case a series rule fixes: the
 * rent is one Venmo payment among many.
 */
const WALLETS = ["VENMO", "ZELLE", "CASH APP", "CASHAPP"];

/**
 * The merchant a description belongs to.
 *
 * Bank descriptions carry a store number, a card-processor prefix and a
 * trailing phone number, all of which change between charges at the same
 * shop. Stripping them is what lets one decision cover every charge from a
 * merchant rather than one store number out of five.
 */
export function merchantKey(description) {
  const text = String(description ?? "")
    .toUpperCase()
    // Card-processor and wallet prefixes: TST*, SQ *, PAYPAL *, SP *, PP*.
    .replace(/\b(TST\*|SQ ?\*|PAYPAL ?\*|SP ?\*|PP\*)\s*/g, " ")
    // Store and terminal numbers, with or without a hash.
    .replace(/#\s*\d+/g, " ")
    // Phone numbers and other long digit runs, which banks tack on.
    .replace(/[\d\-\s]{7,}/g, (run) => (run.replace(/\D/g, "").length >= 7 ? " " : run))
    .replace(/\b\d{2,}\b/g, " ")
    // Order and transaction codes: five or more characters mixing letters and
    // digits, like the 2H4KL9 in "AMZN Mktp US*2H4KL9".
    .replace(/\b(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{5,}\b/g, " ")
    // Punctuation that varies between exports of the same merchant.
    .replace(/[^A-Z0-9&'.\- ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cleaned = text.replace(/^(US|USA)\b\s*|\s*\b(US|USA)$/g, "").trim();
  const key = cleaned || text;
  for (const wallet of WALLETS) {
    const name = wallet === "CASHAPP" ? "CASH APP" : wallet;
    if (key === name || key.startsWith(`${name} `)) return name;
  }
  return MERCHANT_ALIASES[key] || key;
}

/** A readable merchant name for the UI, from a raw description. */
export function merchantName(description) {
  const key = merchantKey(description);
  if (!key) return String(description ?? "").trim().slice(0, 60) || "Unknown merchant";
  return key
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .replace(/\b(Usa|Us|Inc|Llc)\b/g, (word) => word.toUpperCase());
}

/**
 * The person on the other end of a wallet send, when the bank names them.
 *
 * A wallet collapses to one payee on purpose — that is what makes "every charge
 * from Venmo" mean anything — but a repayment list that says "Venmo" three times
 * is not readable. The bank writes the name after "TO" or "FROM", so this pulls
 * it back out for display only; nothing is keyed on it.
 */
export function counterpartyName(description) {
  const text = String(description ?? "").toUpperCase().replace(/\s+/g, " ").trim();
  const match = /\b(?:PAYMENT\s+)?(?:TO|FROM)\s+([A-Z][A-Z'.\- ]{1,40})$/.exec(text);
  if (!match) return "";
  const raw = match[1].trim().replace(/\s+/g, " ");
  if (!raw || raw.length < 2) return "";
  return raw
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .replace(/\b([A-Z])\./g, "$1.");
}

/* ---------- dates ---------- */

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function isoDate(value) {
  const text = String(value ?? "").trim().slice(0, 10);
  return ISO_DAY.test(text) ? text : "";
}

export function dayOfMonth(value) {
  const text = isoDate(value);
  return text ? Number(text.slice(8, 10)) : 0;
}

export function lastDayOfMonth(value) {
  const text = isoDate(value);
  if (!text) return 31;
  return new Date(Date.UTC(Number(text.slice(0, 4)), Number(text.slice(5, 7)), 0)).getUTCDate();
}

export function monthKey(value) {
  const text = isoDate(value);
  return text ? text.slice(0, 7) : "";
}

export function monthIndex(value) {
  const text = isoDate(value);
  return text ? Number(text.slice(0, 4)) * 12 + Number(text.slice(5, 7)) - 1 : null;
}

function daysBetween(a, b) {
  const left = Date.parse(`${isoDate(a)}T00:00:00Z`);
  const right = Date.parse(`${isoDate(b)}T00:00:00Z`);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return Infinity;
  return Math.round((right - left) / 86400000);
}

/**
 * How far a charge landed from the day its series usually falls on.
 *
 * A payment due on the 31st posts on the 28th in February, so the day is
 * clamped to the month's length before the distance is taken. A weekend shifts
 * a payment by a day or two, which is what the window is for.
 */
export function dayOffset(value, day) {
  const actual = dayOfMonth(value);
  if (!actual || !day) return Number.POSITIVE_INFINITY;
  return Math.abs(actual - Math.min(day, lastDayOfMonth(value)));
}

export function dayMatches(value, day, window = DAY_WINDOW) {
  if (!day) return true;
  return dayOffset(value, day) <= window;
}

/* ---------- amounts ---------- */

function spreadSlack(amount) {
  return Math.max(SPREAD_SLACK, Math.abs(Number(amount) || 0) * SPREAD_RATE);
}

function ruleSlack(amount) {
  return Math.max(RULE_SLACK, Math.abs(Number(amount) || 0) * RULE_RATE);
}

function median(values) {
  const list = [...values].sort((a, b) => a - b);
  if (!list.length) return 0;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

/* ---------- detection ---------- */

/**
 * Group one payee's charges into amount bands.
 *
 * Ascending, and a band only takes a charge while its whole width stays inside
 * the tolerance: chaining would let $45, $52 and $59 all read as one amount.
 */
function clusterAmounts(entries) {
  const sorted = [...entries].sort((a, b) => a.amount - b.amount || a.date.localeCompare(b.date));
  const clusters = [];
  for (const entry of sorted) {
    let placed = null;
    for (const cluster of clusters) {
      const low = Math.min(cluster.low, entry.amount);
      const high = Math.max(cluster.high, entry.amount);
      if (high - low <= spreadSlack((low + high) / 2)) {
        placed = cluster;
        break;
      }
    }
    if (placed) {
      placed.entries.push(entry);
      placed.low = Math.min(placed.low, entry.amount);
      placed.high = Math.max(placed.high, entry.amount);
    } else {
      clusters.push({ low: entry.amount, high: entry.amount, entries: [entry] });
    }
  }
  return clusters;
}

/** The day of the month that fits the most months, and the charges that fit it. */
function monthlyFit(entries) {
  let best = null;
  for (let day = 1; day <= 31; day += 1) {
    const perMonth = new Map();
    for (const entry of entries) {
      const offset = dayOffset(entry.date, day);
      if (offset > DAY_WINDOW) continue;
      const key = monthKey(entry.date);
      const seen = perMonth.get(key);
      if (!seen || offset < seen.offset) perMonth.set(key, { entry, offset });
    }
    if (perMonth.size < MIN_MONTHS) continue;
    const months = [...perMonth.keys()].sort();
    const span = monthIndex(`${months[months.length - 1]}-01`) - monthIndex(`${months[0]}-01`);
    if (months.length < CONSECUTIVE_RATIO * (span + 1)) continue;
    const chosen = months.map((month) => perMonth.get(month).entry);
    const totalOffset = [...perMonth.values()].reduce((sum, value) => sum + value.offset, 0);
    const fit = { cadence: MONTHLY, day, entries: chosen, months, span, totalOffset };
    if (
      !best ||
      fit.months.length > best.months.length ||
      (fit.months.length === best.months.length && fit.totalOffset < best.totalOffset) ||
      (fit.months.length === best.months.length &&
        fit.totalOffset === best.totalOffset &&
        fit.day < best.day)
    ) {
      best = fit;
    }
  }
  return best;
}

/**
 * Is one charge the only one of its size in its month?
 *
 * This is what tells a bill from a shop. A grocery store visited four times a
 * month has four amounts close enough to band together, and one of them happens
 * to fall near the same day each month — but the *same* charge does not come
 * back, a different one does. A bill comes once, and nothing else from that
 * payee in that month is within the tolerance of it.
 */
function uniqueInMonth(entry, entries) {
  const month = monthKey(entry.date);
  let sameSize = 0;
  for (const other of entries) {
    if (other === entry || monthKey(other.date) !== month) continue;
    if (Math.abs(other.amount - entry.amount) <= spreadSlack(entry.amount)) sameSize += 1;
  }
  return sameSize === 0;
}

/** How many of a fit's months have that one charge and no other of its size. */
function distinctMonths(fit, entries) {
  let count = 0;
  for (const entry of fit.entries) {
    if (uniqueInMonth(entry, entries)) count += 1;
  }
  return count;
}

/**
 * How many of the months with a charge near the series' day the series covers.
 *
 * This is what separates a bill from a shop whose totals drift. A grocery
 * visited on the 24th every month has a charge near the day in all twelve
 * months, but the amount never comes back, so a band of four months covers a
 * third of them and is not a bill. Rent has a charge near the 2nd in every
 * month and the series covers all of them.
 *
 * A month with no charge near the day at all is silence, not a contradiction:
 * a subscription that started in July is still a subscription.
 */
function dayCoverage(fit, entries) {
  if (!fit.day) return 1;
  const months = new Set();
  for (const entry of entries) {
    if (dayOffset(entry.date, fit.day) <= DAY_WINDOW) months.add(monthKey(entry.date));
  }
  if (!months.size) return 1;
  let covered = 0;
  for (const month of months) {
    if (fit.months.includes(month)) covered += 1;
  }
  return covered / months.size;
}

/** The longest run of charges about two weeks apart. */
function biweeklyFit(entries) {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  let best = [];
  let run = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = daysBetween(sorted[i - 1].date, sorted[i].date);
    if (gap >= 12 && gap <= 17) {
      run.push(sorted[i]);
    } else {
      if (run.length > best.length) best = run;
      run = [sorted[i]];
    }
  }
  if (run.length > best.length) best = run;
  if (best.length < MIN_BIWEEKLY) return null;
  return {
    cadence: BIWEEKLY,
    day: 0,
    entries: best,
    months: [...new Set(best.map((entry) => monthKey(entry.date)))].sort(),
    span: 0,
    totalOffset: 0,
  };
}

/** The same month, once a year. */
function annualFit(entries) {
  const byMonth = new Map();
  for (const entry of entries) {
    const month = entry.date.slice(5, 7);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(entry);
  }
  let best = null;
  for (const list of byMonth.values()) {
    const years = new Map();
    for (const entry of list) {
      const year = entry.date.slice(0, 4);
      if (!years.has(year)) years.set(year, []);
      years.get(year).push(entry);
    }
    const chosen = [...years.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, rows]) => rows[0]);
    if (chosen.length < MIN_ANNUAL) continue;
    const day = dayOfMonth(chosen[0].date);
    const kept = chosen.filter((entry) => dayOffset(entry.date, day) <= DAY_WINDOW);
    if (kept.length < MIN_ANNUAL) continue;
    const span = Number(kept[kept.length - 1].date.slice(0, 4)) - Number(kept[0].date.slice(0, 4));
    if (kept.length < CONSECUTIVE_RATIO * (span + 1)) continue;
    if (!best || kept.length > best.entries.length) {
      best = {
        cadence: ANNUAL,
        day,
        entries: kept,
        months: [...new Set(kept.map((entry) => monthKey(entry.date)))].sort(),
        span,
        totalOffset: 0,
      };
    }
  }
  return best;
}

function seriesId(payeeKey, cadence, low, high, day) {
  return `${payeeKey}|${cadence}|${Math.round(low * 100)}|${Math.round(high * 100)}|${day}`;
}

function makeSeries(payeeKey, fit, direction = OUTGOING) {
  const amounts = fit.entries.map((entry) => entry.amount).sort((a, b) => a - b);
  const typical = median(amounts);
  const amountLow = Math.max(0, amounts[0] - ruleSlack(amounts[0]));
  const amountHigh = amounts[amounts.length - 1] + ruleSlack(amounts[amounts.length - 1]);
  const dates = fit.entries.map((entry) => entry.date).sort();
  return {
    // The direction is part of the identity: a payee that both bills and pays
    // back is two series, and a rule for one must not answer for the other.
    id: `${direction}|${seriesId(payeeKey, fit.cadence, amountLow, amountHigh, fit.day)}`,
    payeeKey,
    payee: merchantName(payeeKey),
    // The name the bank gave, for a list that would otherwise say "Venmo"
    // three times. Display only: nothing is keyed on it.
    counterparty: direction === INCOMING ? counterpartyName(fit.entries[0]?.row?.description) : "",
    cadence: fit.cadence,
    direction,
    amount: typical,
    amountLow,
    amountHigh,
    observedLow: amounts[0],
    observedHigh: amounts[amounts.length - 1],
    day: fit.day,
    window: DAY_WINDOW,
    count: fit.entries.length,
    months: fit.months.length,
    first: dates[0],
    last: dates[dates.length - 1],
    txIds: fit.entries.map((entry) => entry.row?.tx_id).filter(Boolean),
  };
}

/**
 * Every repeating series in the rows, largest first.
 *
 * ``flowFor`` is optional: pass the flow model and the rows are split by what
 * they are. An outgoing series is a bill — spending, and not a transfer or a
 * card payment with no statement. An incoming series is money arriving that is
 * not a transfer or a refund: a roommate's Venmo, a shared bill paid back. Both
 * are worth detecting, because a repayment comes back every month just as
 * reliably as the rent does.
 *
 * Without ``flowFor`` the sign decides: an outflow is a bill, an inflow is money
 * coming in. That is what lets the Python mirror and a caller with raw rows get
 * the same answer.
 */
export function detectSeries(rows, { flowFor = null } = {}) {
  const byPayee = new Map();
  for (const row of rows || []) {
    const date = isoDate(row?.transaction_date ?? row?.date);
    if (!date) continue;
    const raw = Number(row?.amount) || 0;
    const amount = Math.abs(raw);
    if (!(amount > 0)) continue;
    let direction;
    if (flowFor) {
      const flow = flowFor(row);
      if (!flow) continue;
      if (flow.kind === "spending" && !flow.unmatchedPayment) direction = OUTGOING;
      else if (flow.kind === "income" || flow.kind === "repayment") direction = INCOMING;
      else continue;
    } else {
      // The sign is the direction when nothing else says. A bank export writes
      // money out as positive and money in as negative; a card statement writes
      // a purchase as positive and a credit as negative.
      direction = raw < 0 ? INCOMING : OUTGOING;
    }
    const key = merchantKey(row?.description);
    if (!key) continue;
    const bucket = `${direction}\u0001${key}`;
    if (!byPayee.has(bucket)) byPayee.set(bucket, { key, direction, entries: [] });
    byPayee.get(bucket).entries.push({ row, date, amount });
  }

  const out = [];
  for (const { key, direction, entries } of byPayee.values()) {
    for (const cluster of clusterAmounts(entries)) {
      if (cluster.entries.length < MIN_MONTHS) continue;
      // Whichever cadence explains the most charges wins. A fortnightly
      // paycheque also fits a monthly reading for three months running, and
      // three charges is the weaker answer.
      const fits = [monthlyFit(cluster.entries), biweeklyFit(cluster.entries), annualFit(cluster.entries)]
        .filter(Boolean)
        .sort((a, b) => b.entries.length - a.entries.length);
      const fit = fits[0];
      if (!fit) continue;
      // A bill is the only charge of its size in its month, and it is the
      // charge that comes back on that day. Without both, a shop visited four
      // times a month reads as a bill: one visit lands near the same day every
      // month, and a band of four months out of twelve looks regular.
      if (fit.cadence === MONTHLY) {
        if (distinctMonths(fit, entries) < DISTINCT_RATIO * fit.months.length) continue;
        if (dayCoverage(fit, entries) < DAY_COVERAGE) continue;
      }
      out.push(makeSeries(key, fit, direction));
    }
  }
  out.sort((a, b) => b.amount - a.amount || a.payee.localeCompare(b.payee));
  return out;
}

/** Which way a row's money goes, for matching it to a series of that direction. */
export function rowDirection(row) {
  return (Number(row?.amount) || 0) < 0 ? INCOMING : OUTGOING;
}

/** The series a charge belongs to, if one of them covers it. */
export function seriesForRow(series, row) {
  const key = merchantKey(row?.description);
  const amount = Math.abs(Number(row?.amount) || 0);
  const date = isoDate(row?.transaction_date ?? row?.date);
  const direction = rowDirection(row);
  if (!key || !date) return null;
  for (const candidate of series || []) {
    if (candidate.payeeKey !== key) continue;
    // A payee that both bills and pays back is two series. The direction is
    // what keeps a rule for the rent from answering for the repayment of it.
    if ((candidate.direction || OUTGOING) !== direction) continue;
    if (amount < candidate.amountLow || amount > candidate.amountHigh) continue;
    if (candidate.cadence !== BIWEEKLY && !dayMatches(date, candidate.day, candidate.window)) continue;
    return candidate;
  }
  return null;
}

/* ---------- the rule a series saves ---------- */

/** The stored rule for a detected series: payee, amount range, day window. */
export function seriesRuleFrom(series) {
  if (!series?.payeeKey) return null;
  return {
    id: series.id,
    payee: series.payeeKey,
    direction: series.direction || OUTGOING,
    // The person the bank named, so the change line can say "Venmo from J Kim"
    // long after the charges it was read from are gone.
    counterparty: series.counterparty || "",
    cadence: CADENCES.includes(series.cadence) ? series.cadence : MONTHLY,
    amountCents: Math.round(Number(series.amount) * 100),
    lowCents: Math.round(Number(series.amountLow) * 100),
    highCents: Math.round(Number(series.amountHigh) * 100),
    day: Number(series.day) || 0,
    window: Number(series.window) || DAY_WINDOW,
  };
}

/** The saved rule that covers a charge, or null. */
export function seriesRuleFor(decisions, row) {
  const rules = decisions?.series;
  if (!rules || typeof rules !== "object") return null;
  const key = merchantKey(row?.description);
  if (!key) return null;
  const cents = Math.round(Math.abs(Number(row?.amount) || 0) * 100);
  const date = isoDate(row?.transaction_date ?? row?.date);
  const direction = rowDirection(row);
  if (!date) return null;
  for (const [id, rule] of Object.entries(rules)) {
    if (!rule || rule.payee !== key) continue;
    if ((rule.direction || OUTGOING) !== direction) continue;
    if (cents < rule.lowCents || cents > rule.highCents) continue;
    if (rule.cadence !== BIWEEKLY && !dayMatches(date, rule.day, rule.window)) continue;
    return { id, ...rule };
  }
  return null;
}

/** The saved rule that already answers for a detected series, or "". */
export function savedRuleId(decisions, series) {
  const rules = decisions?.series || {};
  for (const [id, rule] of Object.entries(rules)) {
    if (!rule || rule.payee !== series?.payeeKey) continue;
    if ((rule.direction || OUTGOING) !== (series.direction || OUTGOING)) continue;
    if (Number(rule.lowCents) > Math.round(series.amountHigh * 100)) continue;
    if (Number(rule.highCents) < Math.round(series.amountLow * 100)) continue;
    if (rule.cadence !== BIWEEKLY && !dayMatches(series.first, rule.day, rule.window)) continue;
    return id;
  }
  return "";
}

/* ---------- the suggestion ---------- */

/**
 * An incoming series that looks like a split of an outgoing one.
 *
 * This is the owner's own situation: he pays the whole rent and his roommates
 * pay him back. The rent leaves on the 2nd at $1,850 and the Venmo arrives on
 * the 3rd at $925 — half, a day later. When an incoming series is a simple
 * fraction of a bill (half, a third, a quarter) and lands close to it, that is
 * worth *offering*, never applying: the visitor may well be paying that money
 * back out again, and only they know.
 *
 * Deliberately strict, because a wrong suggestion is worse than none: the share
 * has to be exact within 15%, the day within ten, and the bill has to be worth
 * more than the repayment.
 */
export function repaymentSuggestions(series) {
  const list = series || [];
  const bills = list.filter((entry) => (entry.direction || OUTGOING) === OUTGOING);
  const incoming = list.filter((entry) => entry.direction === INCOMING);
  const out = [];
  for (const credit of incoming) {
    let best = null;
    for (const bill of bills) {
      if (bill.amount <= credit.amount) continue;
      const ratio = bill.amount / credit.amount;
      const share = REPAYMENT_SHARES.find(
        (candidate) => Math.abs(ratio - candidate) / candidate <= SUGGESTION_TOLERANCE,
      );
      if (!share) continue;
      const days = Math.abs((dayOfMonth(credit.first) || 0) - (bill.day || 0));
      if (bill.cadence !== BIWEEKLY && days > SUGGESTION_DAYS) continue;
      // The closest fit wins: a bill this credit splits almost exactly beats one
      // it only roughly divides.
      const miss = Math.abs(ratio - share) / share;
      if (!best || miss < best.miss || (miss === best.miss && days < best.days)) {
        best = { series: credit, bill, share, days, miss };
      }
    }
    if (best) out.push(best);
  }
  return out;
}

/* ---------- wording ---------- */

function moneyWhole(value) {
  const abs = Math.abs(Number(value) || 0);
  return `$${abs.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function ordinal(n) {
  const rest = n % 100;
  if (rest >= 11 && rest <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

/** "the 1st", "the 22nd", "month end". */
export function dayLabel(day) {
  return day >= 29 ? "month end" : `the ${ordinal(day)}`;
}

/** "about $1,850 · around the 2nd · 12 payments". */
export function seriesWhen(series) {
  if (!series) return "";
  const amount = `about ${moneyWhole(series.amount)}`;
  const when =
    series.cadence === BIWEEKLY
      ? "every two weeks"
      : series.cadence === ANNUAL
        ? "once a year"
        : `around ${dayLabel(series.day)}`;
  const count = `${series.count} payment${series.count === 1 ? "" : "s"}`;
  return `${amount} · ${when} · ${count}`;
}

/** "Venmo · about $1,850 · around the 2nd · 12 payments". */
export function seriesLine(series) {
  if (!series) return "";
  // Money coming in reads "from" the person, because that is how a repayment is
  // said out loud: "Venmo from J Kim".
  if (series.direction === INCOMING && series.counterparty) {
    return `${series.payee} from ${series.counterparty} · ${seriesWhen(series)}`;
  }
  return `${series.payee} · ${seriesWhen(series)}`;
}

/** "Venmo, about $1,850 around the 2nd" — for a toast or a change line. */
export function seriesRuleLabel(series) {
  if (!series) return "";
  const when =
    series.cadence === BIWEEKLY
      ? "every two weeks"
      : series.cadence === ANNUAL
        ? "once a year"
        : `around ${dayLabel(series.day)}`;
  const who =
    series.direction === INCOMING && series.counterparty
      ? `${series.payee} from ${series.counterparty}`
      : series.payee;
  return `${who}, about ${moneyWhole(series.amount)} ${when}`;
}

/** The same wording for a stored rule, which carries no count. */
export function ruleLabel(rule) {
  if (!rule) return "";
  const when =
    rule.cadence === BIWEEKLY
      ? "every two weeks"
      : rule.cadence === ANNUAL
        ? "once a year"
        : `around ${dayLabel(rule.day)}`;
  const who =
    rule.direction === INCOMING && rule.counterparty
      ? `${merchantName(rule.payee)} from ${rule.counterparty}`
      : merchantName(rule.payee);
  const target =
    rule.flow === "repayment" && rule.repaymentFor ? ` → repayment for ${rule.repaymentFor}` : "";
  return `${who}, about ${moneyWhole(Number(rule.amountCents) / 100)} ${when}${target}`;
}

/** "repayment for Rent" — what a repayment decision is, in three words. */
export function repaymentLabel(category) {
  const name = String(category || "").trim();
  return name ? `repayment for ${name}` : "a repayment";
}

/** Whether a series is worth a line in the list. */
export function isWorthShowing(series) {
  const amount = Number(series?.amount) || 0;
  const count = Number(series?.count) || 0;
  return amount >= MIN_SHOWN_AMOUNT && amount * count >= MIN_SHOWN_TOTAL;
}

/**
 * The series worth a line in "Repeating payments".
 *
 * Every bill is worth a line. Money *in* is not: a paycheque and a month of
 * interest are repeating and neither is something to file, so listing them
 * would bury the one line that matters. An incoming series earns a line only
 * when it looks like a repayment of a bill, or when the visitor has already
 * filed it as one.
 */
export function listSeries(series, decisions = null) {
  const suggested = new Set(repaymentSuggestions(series).map((entry) => entry.series.id));
  return (series || []).filter((entry) => {
    if (!isWorthShowing(entry)) return false;
    if ((entry.direction || OUTGOING) === OUTGOING) return true;
    const ruleId = savedRuleId(decisions, entry);
    const rule = ruleId ? decisions.series[ruleId] : null;
    return rule?.flow === "repayment" || suggested.has(entry.id);
  });
}
