/** Coverage and gap computation for the Statements Gantt. */

import assert from "node:assert/strict";
import test from "node:test";

import {
  MIN_GAP_DAYS,
  assignLanes,
  buildCoverageModel,
  fileGaps,
  fromDayNumber,
  gapThresholdDays,
  medianGapDays,
  mergeGaps,
  mergeIntervals,
  monthsBetween,
  shortSpan,
  toDayNumber,
  transactionGaps,
} from "../js/coverage.js";

const iso = (start, end) => ({ start, end });

/** One file per month, no holes, no long silences. */
function steadyFile(card, month, { every = 3, daysInMonth = 28 } = {}) {
  const dates = [];
  for (let day = 1; day <= daysInMonth; day += every) {
    dates.push(`${month}-${String(day).padStart(2, "0")}`);
  }
  return { name: `${card} ${month}.csv`, card, dates, count: dates.length };
}

test("day numbers round-trip and reject nonsense", () => {
  assert.equal(fromDayNumber(toDayNumber("2026-04-03")), "2026-04-03");
  assert.equal(toDayNumber("nope"), null);
  assert.equal(toDayNumber(""), null);
  assert.equal(toDayNumber("2026-13-01"), null);
});

test("median gap and threshold follow the card's own habit", () => {
  // Every 3 days: a 3-day median, so the threshold is the 10-day floor.
  const busy = ["2026-01-01", "2026-01-04", "2026-01-07", "2026-01-10"];
  assert.equal(medianGapDays(busy), 3);
  assert.equal(gapThresholdDays(busy), MIN_GAP_DAYS);

  // Twice a month: a ~15-day median, so 45 days of silence is the bar.
  const quiet = ["2026-01-01", "2026-01-16", "2026-01-31", "2026-02-15"];
  assert.equal(medianGapDays(quiet), 15);
  assert.equal(gapThresholdDays(quiet), 45);
});

test("a card with one transaction has no habit to measure", () => {
  assert.equal(medianGapDays(["2026-03-04"]), null);
  assert.equal(gapThresholdDays(["2026-03-04"]), MIN_GAP_DAYS);
});

test("intervals merge when they touch or overlap", () => {
  const merged = mergeIntervals([iso("2026-01-01", "2026-01-31"), iso("2026-02-01", "2026-02-28")]);
  assert.deepEqual(merged, [
    { start: toDayNumber("2026-01-01"), end: toDayNumber("2026-02-28") },
  ]);
  const apart = mergeIntervals([iso("2026-01-01", "2026-01-31"), iso("2026-03-01", "2026-03-31")]);
  assert.equal(apart.length, 2);
});

test("a hole between two files is a missing-statements gap", () => {
  const gaps = fileGaps([iso("2026-01-01", "2026-03-31"), iso("2026-06-01", "2026-06-30")]);
  assert.equal(gaps.length, 1);
  assert.equal(fromDayNumber(gaps[0].startDay), "2026-04-01");
  assert.equal(fromDayNumber(gaps[0].endDay), "2026-05-31");
  assert.equal(gaps[0].reason, "missing");
});

test("overlapping files do not invent a gap", () => {
  const gaps = fileGaps([iso("2026-01-01", "2026-04-30"), iso("2026-03-01", "2026-06-30")]);
  assert.deepEqual(gaps, []);
});

test("a quiet stretch inside covered dates is a lull, not a missing statement", () => {
  const merged = mergeIntervals([iso("2026-01-01", "2026-06-30")]);
  const dates = ["2026-01-05", "2026-01-20", "2026-04-10", "2026-04-25"];
  const gaps = transactionGaps(dates, { merged, threshold: 30 });
  assert.equal(gaps.length, 1);
  assert.equal(fromDayNumber(gaps[0].startDay), "2026-01-21");
  assert.equal(fromDayNumber(gaps[0].endDay), "2026-04-09");
  assert.equal(gaps[0].reason, "quiet");
});

test("a quiet stretch outside covered dates is a missing statement", () => {
  const merged = mergeIntervals([iso("2026-01-01", "2026-01-31"), iso("2026-05-01", "2026-05-31")]);
  const dates = ["2026-01-05", "2026-01-20", "2026-05-10", "2026-05-25"];
  const gaps = transactionGaps(dates, { merged, threshold: 30 });
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].reason, "missing");
});

test("merging gaps lets a missing statement outrank a lull", () => {
  const merged = mergeGaps([
    { startDay: 10, endDay: 20, reason: "quiet" },
    { startDay: 15, endDay: 30, reason: "missing" },
  ]);
  assert.deepEqual(merged, [{ startDay: 10, endDay: 30, reason: "missing" }]);
});

test("overlapping bars on one card land on separate lanes", () => {
  const bars = assignLanes([
    { file: "a", startDay: 1, endDay: 40 },
    { file: "b", startDay: 20, endDay: 60 },
    { file: "c", startDay: 45, endDay: 70 },
  ]);
  assert.deepEqual(bars.map((bar) => bar.lane), [0, 1, 0]);
});

test("monthsBetween walks every calendar month including both ends", () => {
  assert.deepEqual(monthsBetween("2026-01-15", "2026-04-02"), ["2026-01", "2026-02", "2026-03", "2026-04"]);
  assert.deepEqual(monthsBetween("2026-12-01", "2027-02-01"), ["2026-12", "2027-01", "2027-02"]);
  assert.deepEqual(monthsBetween("2026-02-01", "2026-01-01"), []);
});

test("spans read in plain words", () => {
  assert.equal(shortSpan("2026-04-03", "2026-05-02"), "Apr 3 – May 2");
  assert.equal(shortSpan("2026-01-01", "2026-12-28"), "Jan 1 – Dec 28");
  assert.equal(shortSpan("2026-04-03", "2026-04-03"), "Apr 3");
});

test("a single complete file reads as complete", () => {
  const model = buildCoverageModel({ files: [steadyFile("Amex", "2026-01")] });
  assert.equal(model.cards.length, 1);
  const card = model.cards[0];
  assert.equal(card.status.kind, "complete");
  assert.match(card.status.label, /^Complete Jan 1 – Jan 28$/);
  assert.deepEqual(card.gaps, []);
  assert.equal(model.gapCount, 0);
  assert.equal(model.summary, "1 card, no gaps");
});

test("a missing middle month is reported as a gap with the dates", () => {
  const files = [steadyFile("Amex", "2026-01"), steadyFile("Amex", "2026-02"), steadyFile("Amex", "2026-05")];
  const model = buildCoverageModel({ files });
  const card = model.cards[0];
  assert.equal(card.status.kind, "gap");
  assert.match(card.status.label, /^Gap: Mar 1 – Apr 30 \(no statements\)/);
  assert.equal(model.gapCount, 1);
  assert.equal(model.summary, "1 card, 1 gap");
});

test("a card that stops well before the others is flagged as ending short", () => {
  const files = [
    ...["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"].map((m) => steadyFile("Amex", m)),
    ...["2026-01", "2026-02"].map((m) => steadyFile("Discover", m)),
  ];
  const model = buildCoverageModel({ files });
  const discover = model.cards.find((card) => card.name === "Discover");
  assert.equal(discover.endsEarly, true);
  assert.equal(discover.status.kind, "ends-early");
  assert.match(discover.status.label, /^Ends Feb 28, newer statements missing$/);
  const amex = model.cards.find((card) => card.name === "Amex");
  assert.equal(amex.endsEarly, false);
  assert.equal(amex.status.kind, "complete");
});

test("a genuinely quiet card is not flagged", () => {
  // Twice a month for six months, with the files covering every day.
  const dates = [];
  for (const month of ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]) {
    dates.push(`${month}-05`, `${month}-20`);
  }
  const files = [{ name: "quiet.csv", card: "Quiet", dates, count: dates.length }];
  const model = buildCoverageModel({ files });
  const card = model.cards[0];
  // A ~15-day habit means 45 quiet days are needed; the 15-day gaps are fine.
  assert.deepEqual(card.gaps, []);
  assert.equal(card.status.kind, "complete");
});

test("a card that goes silent for far longer than usual is a quiet stretch", () => {
  const dates = [];
  for (const month of ["2026-01", "2026-02", "2026-03"]) dates.push(`${month}-05`, `${month}-20`);
  // Nothing in April or May, then back in June.
  for (const month of ["2026-06"]) dates.push(`${month}-05`, `${month}-20`);
  const files = [{ name: "lull.csv", card: "Lull", dates, count: dates.length }];
  const model = buildCoverageModel({ files });
  const card = model.cards[0];
  assert.equal(card.gaps.length, 1);
  assert.equal(card.gaps[0].reason, "quiet");
  assert.match(card.status.label, /^No spending Mar 21 – Jun 4/);
  assert.equal(model.gapCount, 0, "a lull is not a missing statement");
});

test("two overlapping files on one card stack onto two lanes", () => {
  const files = [
    { name: "jan-jun.csv", card: "Amex", dates: ["2026-01-05", "2026-06-20"], count: 2 },
    { name: "mar-aug.csv", card: "Amex", dates: ["2026-03-02", "2026-08-30"], count: 2 },
  ];
  const model = buildCoverageModel({ files });
  const card = model.cards[0];
  assert.equal(card.lanes, 2);
  assert.deepEqual(card.bars.map((bar) => bar.lane).sort(), [0, 1]);
  assert.deepEqual(card.gaps, [], "overlap is not a gap");
  assert.deepEqual(card.intervals, [{ start: "2026-01-05", end: "2026-08-30" }]);
});

test("a statement period wins over the transaction dates", () => {
  const files = [
    {
      name: "period.csv",
      card: "Amex",
      dates: ["2026-02-10"],
      count: 1,
      period: { start: "2026-02-01", end: "2026-02-28" },
    },
  ];
  const model = buildCoverageModel({ files });
  assert.deepEqual(model.cards[0].intervals, [{ start: "2026-02-01", end: "2026-02-28" }]);
});

test("the card filter hides rows without inventing gaps", () => {
  const files = [
    ...["2026-01", "2026-02"].map((m) => steadyFile("Amex", m)),
    ...["2026-01", "2026-02"].map((m) => steadyFile("Discover", m)),
  ];
  const all = buildCoverageModel({ files });
  assert.equal(all.cards.length, 2);
  const filtered = buildCoverageModel({ files, onlyCards: new Set(["Discover"]) });
  assert.deepEqual(filtered.cards.map((card) => card.name), ["Discover"]);
  assert.equal(filtered.cards[0].endsEarly, false, "the hidden card must not make this one look short");
  assert.equal(filtered.gapCount, 0);
});

test("the range spans every card and the months cover it", () => {
  const files = [steadyFile("Amex", "2026-01"), steadyFile("Discover", "2026-04")];
  const model = buildCoverageModel({ files });
  assert.equal(model.range.start, "2026-01-01");
  assert.equal(model.range.end, "2026-04-28");
  assert.deepEqual(model.months, ["2026-01", "2026-02", "2026-03", "2026-04"]);
  assert.equal(model.range.multiYear, false);
});

test("dates in two years keep the year in the labels", () => {
  const files = [
    { name: "a.csv", card: "Amex", dates: ["2025-11-02", "2025-12-20"], count: 2 },
    { name: "b.csv", card: "Amex", dates: ["2026-01-03", "2026-02-04"], count: 2 },
  ];
  const model = buildCoverageModel({ files });
  assert.equal(model.range.multiYear, true);
  assert.match(model.cards[0].status.label, /2025/);
});

test("an empty import produces an empty model rather than throwing", () => {
  const model = buildCoverageModel({ files: [] });
  assert.deepEqual(model.cards, []);
  assert.equal(model.summary, "");
  assert.equal(model.range.start, null);
  assert.deepEqual(model.months, []);
});

test("the summary counts cards, gaps and short endings in plain words", () => {
  const files = [
    ...["2026-01", "2026-02", "2026-04"].map((m) => steadyFile("Amex", m)),
    ...["2026-01", "2026-02", "2026-03", "2026-04"].map((m) => steadyFile("Journey", m)),
    ...["2026-01"].map((m) => steadyFile("Discover", m)),
  ];
  const model = buildCoverageModel({ files });
  assert.equal(model.cards.length, 3);
  assert.equal(model.gapCount, 1);
  assert.match(model.summary, /^3 cards, 1 gap, 1 ending short$/);
});

test("colors come from the shared card palette", () => {
  const files = [steadyFile("Amex", "2026-01"), steadyFile("Discover", "2026-01")];
  const model = buildCoverageModel({ files, colorFor: (card) => (card === "Amex" ? "#628ccb" : "#aa7d50") });
  assert.deepEqual(model.cards.map((card) => card.color), ["#628ccb", "#aa7d50"]);
});

test("an explicit mapping reports each file once, so coverage bars are not doubled", async () => {
  // Regression: a file with a saved mapping used to produce two reports, which
  // showed up as a duplicate row after renaming a card and as a duplicate bar.
  const { importStatementFiles } = await import("../js/import_mapping.js");
  const text = ["Date,Description,Amount,Category", "01/05/2026,SHOP,10.00,Groceries", ""].join("\n");
  const base = importStatementFiles([["a.csv", text]]).reports[0].mapping;
  const result = importStatementFiles([["a.csv", text]], { "a.csv": { ...base, card: "Amex" } });
  assert.equal(result.reports.filter((report) => report.name === "a.csv").length, 1);
  assert.equal(result.stats.recognized, 1);
});
