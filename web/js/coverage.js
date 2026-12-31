/** Statement coverage: which dates each card's uploaded files actually cover.
 *
 * Pure data, no DOM. The view in coverage_view.js draws a Gantt-style timeline
 * from this model.
 *
 * Two questions are answered separately, because they mean different things to
 * a person looking at their statements:
 *
 *   - Do the files I uploaded join up? A hole between two files on the same
 *     card means there are statements missing from the folder.
 *   - Is there a stretch with no spending? That can be a quiet card, not a
 *     missing statement, so it is reported differently and never as an alarm.
 *
 * The gap threshold adapts to how busy the card is: a card that spends every
 * day gets flagged after about ten quiet days, while a card that spends twice a
 * month is only flagged once the silence is far longer than its own habit. That
 * is what keeps a genuinely quiet card from lighting up.
 */

const DAY_MS = 86400000;

/** A quiet stretch shorter than this is never worth mentioning. */
export const MIN_GAP_DAYS = 10;

/** How many times a card's usual spacing counts as "noticeably longer". */
export const QUIET_GAP_FACTOR = 3;

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad(n) {
  return String(n).padStart(2, "0");
}

/** "2026-04-03" -> whole days since the epoch. Null for anything unparsable. */
export function toDayNumber(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? "").trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(ms)) return null;
  return Math.round(ms / DAY_MS);
}

export function fromDayNumber(day) {
  const numeric = typeof day === "number" ? day : toDayNumber(day);
  if (numeric == null) return "";
  const date = new Date(numeric * DAY_MS);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** "2026-04-03" -> "Apr 3", plus the year when the data spans more than one. */
export function shortDate(iso, { withYear = false } = {}) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? "").trim());
  if (!match) return String(iso ?? "");
  const label = `${MONTH_SHORT[Number(match[2]) - 1] || match[2]} ${Number(match[3])}`;
  return withYear ? `${label}, ${match[1]}` : label;
}

/** "2026-04-03" .. "2026-05-02" -> "Apr 3 – May 2". */
export function shortSpan(startIso, endIso, { withYear = false } = {}) {
  if (!startIso && !endIso) return "";
  if (!endIso || startIso === endIso) return shortDate(startIso || endIso, { withYear });
  return `${shortDate(startIso, { withYear })} – ${shortDate(endIso, { withYear })}`;
}

/** Sorted, de-duplicated day numbers from ISO dates or day numbers. */
export function distinctDays(dates) {
  const seen = new Set();
  for (const value of dates || []) {
    const day = asDay(value);
    if (day != null) seen.add(day);
  }
  return [...seen].sort((a, b) => a - b);
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The card's own idea of "normal" — the middle gap between two transaction
 * dates. Null when there are fewer than two dates to measure.
 */
export function medianGapDays(dates) {
  const days = distinctDays(dates);
  if (days.length < 2) return null;
  const gaps = [];
  for (let i = 1; i < days.length; i += 1) gaps.push(days[i] - days[i - 1]);
  return median(gaps);
}

/** How many quiet days this card gets before it counts as a gap. */
export function gapThresholdDays(dates) {
  const usual = medianGapDays(dates);
  if (usual == null) return MIN_GAP_DAYS;
  return Math.max(MIN_GAP_DAYS, Math.round(QUIET_GAP_FACTOR * usual));
}

/** Day number from either an ISO date or an already-converted day number. */
function asDay(value) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  return toDayNumber(value);
}

function normalizeInterval(interval) {
  const start = asDay(interval?.start);
  const end = asDay(interval?.end);
  if (start == null || end == null) return null;
  return start <= end ? { start, end } : { start: end, end: start };
}

/** Union of date ranges, sorted and with touching or overlapping ranges joined. */
export function mergeIntervals(intervals) {
  const list = (intervals || [])
    .map(normalizeInterval)
    .filter(Boolean)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const interval of list) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end + 1) {
      if (interval.end > last.end) last.end = interval.end;
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

/** True when every day of [start, end] sits inside one merged range. */
function insideCoverage(merged, start, end) {
  return merged.some((range) => start >= range.start && end <= range.end);
}

/**
 * Holes between one card's files.
 *
 * These are the unambiguous ones: if file A stops on March 31 and file B only
 * starts on June 1, there are no statements for April and May whatever the
 * card's spending habits look like.
 *
 * Consecutive monthly exports rarely touch — one statement closes on the 28th
 * and the next opens on the 1st — so a hole shorter than `minDays` is treated
 * as the ordinary seam between statements, not a missing one. A whole missing
 * month always clears that floor, whatever the card's spending habit.
 */
export function fileGaps(intervals, { minDays = MIN_GAP_DAYS } = {}) {
  const sorted = (intervals || [])
    .map(normalizeInterval)
    .filter(Boolean)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const gaps = [];
  let reach = null;
  for (const interval of sorted) {
    if (reach != null && interval.start > reach + 1) {
      const length = interval.start - reach - 1;
      if (length >= minDays) {
        gaps.push({
          startDay: reach + 1,
          endDay: interval.start - 1,
          reason: "missing",
        });
      }
    }
    reach = reach == null ? interval.end : Math.max(reach, interval.end);
  }
  return gaps;
}

/**
 * Quiet stretches between transactions that are longer than the card's habit.
 *
 * Reported with `reason: "quiet"` when the files do cover those dates (so it is
 * a lull, not a missing statement) and `"missing"` when they do not.
 */
export function transactionGaps(dates, { merged = [], threshold = null } = {}) {
  const days = distinctDays(dates);
  const limit = threshold == null ? gapThresholdDays(dates) : threshold;
  const gaps = [];
  for (let i = 1; i < days.length; i += 1) {
    const delta = days[i] - days[i - 1];
    if (delta <= limit) continue;
    const startDay = days[i - 1] + 1;
    const endDay = days[i] - 1;
    gaps.push({
      startDay,
      endDay,
      reason: insideCoverage(merged, startDay, endDay) ? "quiet" : "missing",
    });
  }
  return gaps;
}

/** Overlapping or adjacent gaps become one, so a hole is never reported twice. */
export function mergeGaps(gaps) {
  const sorted = [...(gaps || [])].sort((a, b) => a.startDay - b.startDay || a.endDay - b.endDay);
  const merged = [];
  for (const gap of sorted) {
    const last = merged[merged.length - 1];
    if (last && gap.startDay <= last.endDay + 1) {
      last.endDay = Math.max(last.endDay, gap.endDay);
      // A missing statement outranks a quiet stretch: it is the actionable one.
      if (gap.reason === "missing") last.reason = "missing";
    } else {
      merged.push({ ...gap });
    }
  }
  return merged;
}

/**
 * Greedy lane assignment so two overlapping files on one card are drawn as
 * stacked bars rather than one bar covering the other.
 */
export function assignLanes(bars) {
  const sorted = [...(bars || [])].sort((a, b) => a.startDay - b.startDay || a.endDay - b.endDay);
  const laneEnds = [];
  return sorted.map((bar) => {
    let lane = laneEnds.findIndex((end) => end < bar.startDay);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(bar.endDay);
    } else {
      laneEnds[lane] = bar.endDay;
    }
    return { ...bar, lane };
  });
}

/** Contiguous YYYY-MM keys covering the range, so the axis has every month. */
export function monthsBetween(startIso, endIso) {
  const start = toDayNumber(startIso);
  const end = toDayNumber(endIso);
  if (start == null || end == null || end < start) return [];
  const first = new Date(start * DAY_MS);
  const last = new Date(end * DAY_MS);
  const months = [];
  let year = first.getUTCFullYear();
  let month = first.getUTCMonth();
  while (year < last.getUTCFullYear() || (year === last.getUTCFullYear() && month <= last.getUTCMonth())) {
    months.push(`${year}-${pad(month + 1)}`);
    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
  }
  return months;
}

/** "Jan", or "Jan 26" when the data spans more than one calendar year. */
export function monthTickLabel(ym, { withYear = false } = {}) {
  const [year, month] = String(ym).split("-");
  const name = MONTH_SHORT[Number(month) - 1] || String(ym);
  return withYear ? `${name} ${year.slice(2)}` : name;
}

function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** The one-line status a person can act on. */
function cardStatus(card, { multiYear }) {
  const withYear = multiYear;
  const gaps = card.gapDays || [];
  const largest = [...gaps].sort((a, b) => b.endDay - b.startDay - (a.endDay - a.startDay))[0];
  if (largest) {
    const span = shortSpan(fromDayNumber(largest.startDay), fromDayNumber(largest.endDay), { withYear });
    const extra = gaps.length > 1 ? ` (+${gaps.length - 1} more)` : "";
    const label =
      largest.reason === "missing"
        ? `Gap: ${span} (no statements)${extra}`
        : `No spending ${span}${extra}`;
    const tail = card.endsEarly ? ` · ends ${shortDate(fromDayNumber(card.lastDay), { withYear })}` : "";
    return { kind: largest.reason === "missing" ? "gap" : "quiet", label: `${label}${tail}` };
  }
  if (card.endsEarly) {
    return {
      kind: "ends-early",
      label: `Ends ${shortDate(fromDayNumber(card.lastDay), { withYear })}, newer statements missing`,
    };
  }
  if (card.startsLate) {
    return {
      kind: "starts-late",
      label: `Starts ${shortDate(fromDayNumber(card.firstDay), { withYear })}, earlier statements missing`,
    };
  }
  return {
    kind: "complete",
    label: `Complete ${shortSpan(fromDayNumber(card.firstDay), fromDayNumber(card.lastDay), { withYear })}`,
  };
}

function summaryLine(cards) {
  const gapCount = cards.reduce((sum, card) => sum + card.gaps.filter((gap) => gap.reason === "missing").length, 0);
  const quietCount = cards.reduce((sum, card) => sum + card.gaps.filter((gap) => gap.reason === "quiet").length, 0);
  const edgeCount = cards.filter((card) => card.endsEarly || card.startsLate).length;
  const parts = [plural(cards.length, "card")];
  parts.push(gapCount ? plural(gapCount, "gap") : "no gaps");
  if (quietCount) parts.push(plural(quietCount, "quiet stretch", "quiet stretches"));
  if (edgeCount) parts.push(`${edgeCount} ending short`);
  return parts.join(", ");
}

/**
 * Build the whole coverage picture.
 *
 * @param {object} options
 * @param {Array} options.files  [{ name, card, dates, count, period? }]
 *   `period` ({start, end}) wins over the transaction dates when a CSV exposes a
 *   statement period; none of the supported exports do today.
 * @param {string[]} [options.cards]  card order; defaults to the cards seen
 * @param {Array} [options.colorFor]  (card, index) -> colour
 * @param {Set|Array} [options.onlyCards]  card filter to respect
 */
export function buildCoverageModel({ files = [], cards = null, colorFor = null, onlyCards = null } = {}) {
  const keep = onlyCards ? new Set(onlyCards) : null;
  const perCard = new Map();

  for (const file of files || []) {
    const name = String(file?.name ?? "").trim();
    const card = String(file?.card ?? "").trim();
    if (!name || !card) continue;
    if (keep && !keep.has(card)) continue;

    const period = normalizeInterval(file.period);
    const days = distinctDays(file.dates);
    const startDay = period ? period.start : days[0];
    const endDay = period ? period.end : days[days.length - 1];
    if (startDay == null || endDay == null) continue;

    if (!perCard.has(card)) perCard.set(card, []);
    perCard.get(card).push({
      name,
      startDay,
      endDay,
      dates: days,
      count: Number(file.count ?? days.length) || days.length,
    });
  }

  const names = cards && cards.length ? cards.filter((card) => !keep || keep.has(card)) : [...perCard.keys()];
  const allDays = [...perCard.values()].flat().flatMap((file) => [file.startDay, file.endDay]);
  const rangeStart = allDays.length ? Math.min(...allDays) : null;
  const rangeEnd = allDays.length ? Math.max(...allDays) : null;
  const multiYear =
    rangeStart != null && new Date(rangeStart * DAY_MS).getUTCFullYear() !== new Date(rangeEnd * DAY_MS).getUTCFullYear();

  const built = names
    .filter((card) => perCard.has(card))
    .map((card, index) => {
      const cardFiles = perCard.get(card);
      const intervals = cardFiles.map((file) => ({ start: file.startDay, end: file.endDay }));
      const merged = mergeIntervals(intervals);
      const dates = cardFiles.flatMap((file) => file.dates);
      const threshold = gapThresholdDays(dates);
      const firstDay = Math.min(...cardFiles.map((file) => file.startDay));
      const lastDay = Math.max(...cardFiles.map((file) => file.endDay));

      const gaps = mergeGaps([
        ...fileGaps(intervals),
        ...transactionGaps(dates, { merged, threshold }),
      ]);

      const bars = assignLanes(
        cardFiles.map((file) => ({
          file: file.name,
          startDay: file.startDay,
          endDay: file.endDay,
          count: file.count,
        })),
      );

      const cardEntry = {
        name: card,
        color: colorFor ? colorFor(card, index) : null,
        bars,
        lanes: Math.max(1, ...bars.map((bar) => bar.lane + 1)),
        intervals: merged.map((range) => ({ start: fromDayNumber(range.start), end: fromDayNumber(range.end) })),
        gaps: gaps.map((gap) => ({
          start: fromDayNumber(gap.startDay),
          end: fromDayNumber(gap.endDay),
          days: gap.endDay - gap.startDay + 1,
          reason: gap.reason,
        })),
        gapDays: gaps,
        firstDay,
        lastDay,
        first: fromDayNumber(firstDay),
        last: fromDayNumber(lastDay),
        threshold,
        transactionCount: dates.length,
        endsEarly: rangeEnd != null && rangeEnd - lastDay > threshold,
        startsLate: rangeStart != null && firstDay - rangeStart > threshold,
      };
      return cardEntry;
    });

  const seenCards = new Set(built.map((card) => card.name));
  const extraCards = cards && cards.length ? cards.filter((card) => !seenCards.has(card) && (!keep || keep.has(card))) : [];

  const withStatus = built.map((card) => ({
    ...card,
    status: cardStatus(card, { multiYear }),
  }));

  return {
    cards: withStatus,
    /** Cards the filter hid, so the page can say why they are absent. */
    hiddenCards: extraCards,
    range: {
      start: rangeStart == null ? null : fromDayNumber(rangeStart),
      end: rangeEnd == null ? null : fromDayNumber(rangeEnd),
      startDay: rangeStart,
      endDay: rangeEnd,
      multiYear,
    },
    months: rangeStart == null ? [] : monthsBetween(fromDayNumber(rangeStart), fromDayNumber(rangeEnd)),
    summary: withStatus.length ? summaryLine(withStatus) : "",
    gapCount: withStatus.reduce(
      (sum, card) => sum + card.gaps.filter((gap) => gap.reason === "missing").length,
      0,
    ),
  };
}
