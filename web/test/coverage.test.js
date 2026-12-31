/** Coverage and gap computation for the Statements Gantt. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  MIN_GAP_DAYS,
  buildCoverageModel,
  coverageSegments,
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

test("a card's bar is one continuous run of segments, in order and gap-free", () => {
  const files = [
    ...["2026-01", "2026-02"].map((m) => steadyFile("Amex", m)),
    ...["2026-05"].map((m) => steadyFile("Amex", m)),
  ];
  const model = buildCoverageModel({ files });
  const card = model.cards[0];
  const kinds = card.segments.map((segment) => segment.kind);
  assert.deepEqual(kinds, ["spending", "missing", "spending"]);
  // Contiguous: each segment starts the day after the previous one ends.
  for (let i = 1; i < card.segments.length; i += 1) {
    assert.equal(card.segments[i].startDay, card.segments[i - 1].endDay + 1, "segments must not overlap or leave holes");
  }
  const missing = card.segments.find((segment) => segment.kind === "missing");
  assert.equal(fromDayNumber(missing.startDay), "2026-03-01");
  assert.equal(fromDayNumber(missing.endDay), "2026-04-30");
});

test("a quiet stretch is hatched rather than red, because the statements cover it", () => {
  const dates = [];
  for (const month of ["2026-01", "2026-02", "2026-03", "2026-06"]) dates.push(`${month}-05`, `${month}-20`);
  const model = buildCoverageModel({ files: [{ name: "lull.csv", card: "Lull", dates, count: dates.length }] });
  const card = model.cards[0];
  const quiet = card.segments.filter((segment) => segment.kind === "quiet");
  assert.equal(quiet.length, 1, "the long silence is one quiet run");
  assert.equal(card.segments.some((segment) => segment.kind === "missing"), false, "nothing is missing here");
  // The quiet run is bounded by the transactions either side of it.
  assert.equal(fromDayNumber(quiet[0].startDay), "2026-03-21");
  assert.equal(fromDayNumber(quiet[0].endDay), "2026-06-04");
});

test("a card that stops early runs red to the end of the overall range", () => {
  const files = [
    ...["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"].map((m) => steadyFile("Amex", m)),
    ...["2026-01", "2026-02"].map((m) => steadyFile("Discover", m)),
  ];
  const model = buildCoverageModel({ files });
  const discover = model.cards.find((card) => card.name === "Discover");
  assert.equal(discover.endsEarly, true);
  const tail = discover.segments[discover.segments.length - 1];
  assert.equal(tail.kind, "missing");
  // The red tail reaches the overall end, not just this card's last statement.
  assert.equal(fromDayNumber(tail.endDay), model.range.end);
  assert.equal(fromDayNumber(tail.startDay), "2026-03-01");
});

test("a card that starts late runs red back to the start of the overall range", () => {
  const files = [
    ...["2026-01", "2026-02", "2026-03", "2026-04"].map((m) => steadyFile("Amex", m)),
    ...["2026-04"].map((m) => steadyFile("Late", m)),
  ];
  const model = buildCoverageModel({ files });
  const late = model.cards.find((card) => card.name === "Late");
  assert.equal(late.startsLate, true);
  const head = late.segments[0];
  assert.equal(head.kind, "missing");
  assert.equal(fromDayNumber(head.startDay), model.range.start);
});

test("a card that is only a few days behind is not painted red", () => {
  // Cards rarely line up on the same day; that alone must not look like a
  // missing statement.
  const files = [
    { name: "a.csv", card: "Amex", dates: ["2026-01-01", "2026-03-01"], count: 2 },
    { name: "b.csv", card: "Discover", dates: ["2026-01-04", "2026-02-27"], count: 2 },
  ];
  const model = buildCoverageModel({ files });
  for (const card of model.cards) {
    assert.equal(card.startsLate, false);
    assert.equal(card.endsEarly, false);
    assert.equal(card.segments.some((segment) => segment.kind === "missing"), false, `${card.name} must not be red`);
  }
});

test("coverageSegments leaves no gaps and covers exactly the card's span", () => {
  const card = {
    intervals: [iso("2026-01-01", "2026-02-28"), iso("2026-04-01", "2026-05-31")],
    gapDays: [{ startDay: toDayNumber("2026-01-10"), endDay: toDayNumber("2026-01-20"), reason: "quiet" }],
    startsLate: false,
    endsEarly: false,
  };
  const segments = coverageSegments(card);
  assert.equal(fromDayNumber(segments[0].startDay), "2026-01-01");
  assert.equal(fromDayNumber(segments[segments.length - 1].endDay), "2026-05-31");
  for (let i = 1; i < segments.length; i += 1) {
    assert.equal(segments[i].startDay, segments[i - 1].endDay + 1);
  }
  // Adjacent runs of the same kind are joined, not repeated.
  assert.equal(new Set(segments.map((s) => s.kind)).size, 3);
});

test("the ordinary seam between monthly statements is not painted red", () => {
  // One statement closes Jan 28 and the next opens Feb 1: three uncovered days
  // that are not a missing statement, so the bar must stay continuous.
  const files = [
    { name: "jan.csv", card: "Amex", dates: ["2026-01-05", "2026-01-28"], count: 2 },
    { name: "feb.csv", card: "Amex", dates: ["2026-02-01", "2026-02-26"], count: 2 },
  ];
  const model = buildCoverageModel({ files });
  const card = model.cards[0];
  assert.equal(card.segments.some((segment) => segment.kind === "missing"), false);
  assert.equal(card.segments.length, 1, "the seam joins onto the spending either side");
  assert.equal(fromDayNumber(card.segments[0].startDay), "2026-01-05");
  assert.equal(fromDayNumber(card.segments[0].endDay), "2026-02-26");
});

test("coverageSegments is empty for a card with no statements", () => {
  assert.deepEqual(coverageSegments({ intervals: [] }), []);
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

test("two overlapping files on one card are one continuous solid run", () => {
  const files = [
    { name: "jan-jun.csv", card: "Amex", dates: ["2026-01-05", "2026-06-20"], count: 2 },
    { name: "mar-aug.csv", card: "Amex", dates: ["2026-03-02", "2026-08-30"], count: 2 },
  ];
  const model = buildCoverageModel({ files });
  const card = model.cards[0];
  assert.deepEqual(card.gaps, [], "overlap is not a gap");
  assert.deepEqual(card.intervals, [{ start: "2026-01-05", end: "2026-08-30" }]);
  // One bar, not a lane per file: the overlap is spending, not a second row.
  assert.deepEqual(card.segments, [
    { kind: "spending", startDay: toDayNumber("2026-01-05"), endDay: toDayNumber("2026-08-30") },
  ]);
  // The files are still there for the tooltip.
  assert.equal(card.bars.length, 2);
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

test("every card carries a colour, so its bar and its status dot always agree", () => {
  const files = [steadyFile("Amex", "2026-01"), steadyFile("Some Unknown Card", "2026-01")];
  const model = buildCoverageModel({ files });
  for (const card of model.cards) {
    assert.match(card.color, /^#[0-9a-f]{6}$/i, `${card.name} has no colour`);
  }
  // An explicit palette still wins.
  const themed = buildCoverageModel({ files, colorFor: () => "#628ccb" });
  assert.deepEqual(themed.cards.map((card) => card.color), ["#628ccb", "#628ccb"]);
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

test("the stylesheet's braces balance, so no rule is silently swallowed", () => {
  // Regression: a merge once dropped a closing brace, which nested every rule
  // after it inside an earlier block and made the coverage styles vanish.
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  let depth = 0;
  for (const char of css) {
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    assert.ok(depth >= 0, "a closing brace appeared before its opening brace");
  }
  assert.equal(depth, 0, "every opened block must be closed");
});

test("card labels are padded off the edge and shortened with an ellipsis", async () => {
  const { coverageGeometry, fitLabel, LABEL_CHAR_W } = await import("../js/coverage_view.js");
  const files = [steadyFile("Journey", "2026-01"), steadyFile("A very long card name", "2026-01")];
  const model = buildCoverageModel({ files });

  // Wide: the name sits in the left column and must stay inside it.
  const wide = coverageGeometry(model, { width: 900 });
  for (const row of wide.rows) {
    // Regression: the label used to be drawn at x=0 and "Journey" lost its J.
    assert.ok(row.labelX >= 8, `${row.name} must be padded off the edge`);
    assert.ok(
      row.labelX + row.label.length * LABEL_CHAR_W <= wide.plotLeft,
      `${row.label} must fit its column`,
    );
    if (row.labelTruncated) assert.ok(row.label.endsWith("…"), `${row.label} must end in an ellipsis`);
    else assert.equal(row.label, row.name);
  }

  // Narrow: the name sits above the bar and gets the whole plot width, so it
  // has far more room than the column did.
  const narrow = coverageGeometry(model, { width: 390 });
  assert.equal(narrow.stacked, true);
  const roomInColumn = wide.plotLeft - 8 - 6;
  const roomAboveBar = narrow.plotW;
  assert.ok(roomAboveBar > roomInColumn, "above the bar there is more room than in the column");

  // A name that had to be cut in the column now fits above the bar.
  const long = narrow.rows.find((row) => row.name === "A very long card name");
  assert.equal(long.label, "A very long card name", "the extra room should fit this name whole");

  // Something genuinely too long is still cut, and keeps its full name.
  const tooLong = "A card name so long that no phone could ever hope to show the whole thing at once in one line";
  const huge = coverageGeometry(
    buildCoverageModel({ files: [steadyFile(tooLong, "2026-01")] }),
    { width: 390 },
  );
  assert.equal(huge.rows[0].labelTruncated, true);
  assert.ok(huge.rows[0].label.endsWith("…"));
  assert.equal(huge.rows[0].name, tooLong);

  assert.deepEqual(fitLabel("Amex", 60), { text: "Amex", truncated: false });
  assert.equal(fitLabel("Extraordinarily long", 60).truncated, true);
  assert.ok(fitLabel("Extraordinarily long", 60).text.endsWith("…"));
});

test("a narrow chart puts the name above the bar and gives the bar the full width", async () => {
  const { coverageGeometry, NARROW_WIDTH } = await import("../js/coverage_view.js");
  const model = buildCoverageModel({ files: [steadyFile("Journey", "2026-01")] });

  const narrow = coverageGeometry(model, { width: 390 });
  assert.equal(narrow.stacked, true);
  assert.equal(narrow.labelW, 16, "no label column on a phone, just a tick gutter");
  assert.equal(narrow.rows[0].labelX, 8, "the name still keeps a gutter");
  // The bar uses nearly all the width the label column used to take.
  assert.ok(narrow.plotW > 390 - 92 - 8, "the bar should use the width the column used to take");
  // The name sits above the bar, not beside it.
  assert.ok(narrow.rows[0].labelY < narrow.rows[0].barTop, "the name must sit above its bar");
  // Every tick label fits inside the drawing, so none is cut in half.
  for (const tick of narrow.ticks) {
    assert.ok(tick.x - 12 >= 0, `${tick.label} would be clipped at the left edge`);
    assert.ok(tick.x + 12 <= narrow.width, `${tick.label} would be clipped at the right edge`);
  }

  // The breakpoint itself, both sides.
  assert.equal(coverageGeometry(model, { width: NARROW_WIDTH }).stacked, false);
  assert.equal(coverageGeometry(model, { width: NARROW_WIDTH - 1 }).stacked, true);
  // An explicit labelWidth still wins, which is what a caller or a test wants.
  assert.equal(coverageGeometry(model, { width: 390, labelWidth: 0 }).stacked, true);
  assert.equal(coverageGeometry(model, { width: 390, labelWidth: 92 }).stacked, false);
});

test("a month tick is dropped rather than crowd the one before it", async () => {
  const { monthTickBudget } = await import("../js/coverage_view.js");
  // A full year on a phone: labels are thinned, never doubled up.
  const phone = monthTickBudget(266, 12);
  assert.ok(phone.length < 12, "a phone must not draw all twelve");
  for (let i = 1; i < phone.length; i += 1) {
    assert.ok(phone[i] - phone[i - 1] >= 2, "ticks must be at least two months apart");
  }
  // The old bug: Nov and Dec both kept because the range ended on Dec 28.
  const lastGap = phone[phone.length - 1] - phone[phone.length - 2];
  assert.ok(lastGap >= 2, `the final tick is only ${lastGap} month(s) from the one before`);

  // A wide chart keeps every month.
  assert.deepEqual(monthTickBudget(900, 12), [...Array(12).keys()]);
  assert.deepEqual(monthTickBudget(300, 0), []);
});

test("status rows use the card dot, bold name, and one shared warning tint", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const rule = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Match the selector as a whole, followed by a grouped `,` or the `{` that
    // opens its block, so `.coverage-status` never matches `.coverage-status-row`.
    const match = css.match(new RegExp(`${escaped}\\s*[,{]`));
    assert.ok(match, `missing rule ${selector}`);
    const open = css.indexOf("{", match.index);
    return css.slice(open, css.indexOf("}", open));
  };
  // No browser bullets: the coloured dot replaces them.
  assert.match(rule(".coverage-status"), /list-style:\s*none/);
  assert.match(rule(".coverage-status-row"), /display:\s*flex/);
  assert.match(rule(".coverage-dot"), /border-radius:\s*50%/);
  // The card name is the emphasised part of the row.
  assert.match(rule(".coverage-card"), /font-weight:\s*600/);
  // Gap and ends-early rows must look the same, and complete rows must not be tinted.
  const gap = rule(".coverage-status-row.gap");
  assert.equal(gap, rule(".coverage-status-row.warn"));
  assert.match(gap, /background:/);
  assert.ok(!/\.coverage-status-row\.ok\b/.test(css), "complete rows must have no tint of their own");
});

/* ---------- the chart the visitor actually reads ---------- */

async function viewModule() {
  return import("../js/coverage_view.js");
}

test("each card's row is one bar of contiguous segments, in chart order", async () => {
  const { coverageGeometry } = await viewModule();
  const files = [
    ...["2026-01", "2026-02", "2026-05"].map((m) => steadyFile("Amex", m)),
    ...["2026-01"].map((m) => steadyFile("Journey", m)),
  ];
  const model = buildCoverageModel({ files });
  const geo = coverageGeometry(model, { width: 640 });
  for (const row of geo.rows) {
    assert.ok(row.segments.length >= 1);
    // Segments butt up against each other: no gaps, no overlaps, one bar.
    for (let i = 1; i < row.segments.length; i += 1) {
      const previous = row.segments[i - 1];
      const segment = row.segments[i];
      assert.ok(
        Math.abs(segment.x - (previous.x + previous.w)) < 0.01,
        `${row.name} has a break between segments ${i - 1} and ${i}`,
      );
    }
    for (const segment of row.segments) {
      assert.ok(segment.w >= 2, "a segment is always wide enough to see and tap");
    }
  }
});

test("missing stretches are drawn in the palette's red, not the card colour", async () => {
  const { coverageGeometry } = await viewModule();
  const { MISSING_COLOR } = await import("../js/palette.js");
  const files = [steadyFile("Amex", "2026-01"), steadyFile("Amex", "2026-05")];
  const model = buildCoverageModel({ files, colorFor: () => "#628ccb" });
  const [row] = coverageGeometry(model, { width: 640 }).rows;
  const missing = row.segments.filter((segment) => segment.kind === "missing");
  assert.ok(missing.length >= 1);
  for (const segment of missing) assert.equal(segment.color, MISSING_COLOR);
  const spending = row.segments.find((segment) => segment.kind === "spending");
  assert.equal(spending.color, "#628ccb", "spending keeps the card's own colour");
});

test("the missing red clears contrast on the panel and the page", async () => {
  const { MISSING_COLOR } = await import("../js/palette.js");
  const rgb = MISSING_COLOR.replace("#", "").match(/../g).map((pair) => parseInt(pair, 16));
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
  const contrast = (hex) => {
    const other = hex.replace("#", "").match(/../g).map((pair) => parseInt(pair, 16));
    const l = 0.2126 * channel(other[0]) + 0.7152 * channel(other[1]) + 0.0722 * channel(other[2]);
    const [hi, lo] = luminance > l ? [luminance, l] : [l, luminance];
    return (hi + 0.05) / (lo + 0.05);
  };
  assert.ok(contrast("#161b22") >= 4.5, `red on the panel is only ${contrast("#161b22").toFixed(2)}:1`);
  assert.ok(contrast("#0c0f14") >= 4.5, `red on the page is only ${contrast("#0c0f14").toFixed(2)}:1`);
});

test("a red stretch says what is missing and what to do about it", async () => {
  const { segmentTooltip } = await viewModule();
  const html = segmentTooltip(
    { kind: "missing", startDay: toDayNumber("2026-03-01"), endDay: toDayNumber("2026-04-30") },
    { card: { name: "Discover" } },
  );
  assert.match(html, /Mar 1 – Apr 30/);
  assert.match(html, /likely missing/i);
  assert.match(html, /Upload that period's statement/);
});

test("a hatched stretch says the statements cover it and the card was quiet", async () => {
  const { segmentTooltip } = await viewModule();
  const html = segmentTooltip(
    { kind: "quiet", startDay: toDayNumber("2026-03-21"), endDay: toDayNumber("2026-06-04") },
    { card: { name: "Lull" } },
  );
  assert.match(html, /Mar 21 – Jun 4/);
  assert.match(html, /no spending/i);
  assert.match(html, /statements cover/i);
});

test("a solid stretch names the files that cover it", async () => {
  const { segmentTooltip } = await viewModule();
  const files = [
    { file: "2026 Amex.csv", startDay: toDayNumber("2026-01-01"), endDay: toDayNumber("2026-06-30"), count: 120 },
    { file: "2026 Amex 2.csv", startDay: toDayNumber("2026-05-01"), endDay: toDayNumber("2026-12-31"), count: 80 },
  ];
  const html = segmentTooltip(
    { kind: "spending", startDay: toDayNumber("2026-01-01"), endDay: toDayNumber("2026-12-31") },
    { card: { name: "Amex" }, files },
  );
  // File-level detail lives in the tooltip now that the bar is one run.
  assert.match(html, /2026 Amex\.csv/);
  assert.match(html, /2026 Amex 2\.csv/);
  assert.match(html, /200 transactions/);
});

test("the legend names all three stretch kinds", async () => {
  const { LEGEND } = await viewModule();
  const { SEGMENT_KINDS } = await import("../js/coverage.js");
  // One entry per kind, in the order the model declares them, so the key can
  // never fall out of step with what the chart draws.
  assert.deepEqual(LEGEND.map((entry) => entry.kind), SEGMENT_KINDS);
  assert.deepEqual(LEGEND.map((entry) => entry.label), ["Spending", "No spending", "Likely missing"]);
});

test("the legend swatches are styled for each kind, and red comes from the palette", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  // Blank: no fill, just a faint outline, matching the bar.
  const quiet = /\.coverage-swatch\.quiet\s*\{([^}]*)\}/.exec(css);
  assert.ok(quiet, "the quiet swatch has a rule");
  assert.ok(!/background(-image)?:/.test(quiet[1]), "a blank stretch must have no fill");
  assert.match(quiet[1], /border:/, "but it keeps the faint outline");
  // Red hatch: the warning, drawn as dense stripes with a red edge.
  const missing = /\.coverage-swatch\.missing\s*\{([^}]*)\}/.exec(css);
  assert.ok(missing, "the missing swatch has a rule");
  assert.match(missing[1], /repeating-linear-gradient\(\s*45deg/);
  assert.match(missing[1], /var\(--chart-missing\)/);
  assert.match(css, /--chart-missing:\s*#e0605f/);
});

/* ---------- blank for quiet, red hatch for missing ---------- */

test("a quiet stretch is blank, so the bar visibly carries on through it", async () => {
  const { coverageGeometry } = await viewModule();
  const dates = [];
  for (const month of ["2026-01", "2026-02", "2026-03", "2026-06"]) dates.push(`${month}-05`, `${month}-20`);
  const model = buildCoverageModel({
    files: [{ name: "lull.csv", card: "Lull", dates, count: dates.length }],
    colorFor: () => "#628ccb",
  });
  const [row] = coverageGeometry(model, { width: 640 }).rows;
  const quiet = row.segments.filter((segment) => segment.kind === "quiet");
  const spending = row.segments.filter((segment) => segment.kind === "spending");
  assert.ok(quiet.length >= 1);
  for (const segment of spending) assert.equal(segment.color, "#628ccb");

  // The fill itself is decided at draw time: quiet is transparent, not an ink.
  const source = readFileSync(new URL("../js/coverage_view.js", import.meta.url), "utf8");
  assert.match(source, /fill:\s*quiet \? "transparent"/, "a quiet stretch must have no fill");
  // It keeps a low-contrast outline so the row still reads as one bar.
  assert.match(source, /stroke:\s*quiet \? QUIET_OUTLINE/);
  assert.match(source, /"stroke-opacity":\s*quiet \? 0\.35/, "the outline stays faint");
});

test("only the missing kind is hatched, and the hatch is dense enough to warn", async () => {
  const { HATCH_TILE, HATCH_STROKE } = await viewModule();
  const source = readFileSync(new URL("../js/coverage_view.js", import.meta.url), "utf8");

  // The pattern is the missing red over a transparent base.
  assert.match(source, /stroke:\s*MISSING_COLOR/);
  assert.match(source, /fill:\s*"transparent"/);
  // The hatch is applied to missing only — quiet is transparent, spending solid.
  assert.match(source, /segment\.kind === "missing" \? `url\(#\$\{patternId\(\)\}\)`/);

  // Dense enough to read as a warning at 12px bar height on a phone: the
  // stripes cover a bit over half the tile.
  const ink = HATCH_STROKE / HATCH_TILE;
  assert.ok(ink >= 0.45, `the hatch covers only ${(ink * 100).toFixed(0)}% of the tile, too sparse to warn`);
  assert.ok(ink <= 0.7, `the hatch covers ${(ink * 100).toFixed(0)}% of the tile, too dense to read as a hatch`);
  const opacity = /"stroke-opacity":\s*([\d.]+)/.exec(source);
  assert.ok(opacity, "the stripe has an explicit opacity");
  assert.ok(Number(opacity[1]) >= 0.9, "the stripes must be strong, not washed out");
  // And it keeps a thin red edge, so the segment still reads as a block.
  assert.match(source, /stroke:\s*[^;]*segment\.kind === "missing" \? MISSING_COLOR/);
});

test("a quiet card's status row stays calm, because it is information not a problem", async () => {
  const { statusTone } = await viewModule();
  assert.equal(statusTone({ kind: "quiet" }), "calm");
  // Only the actionable kinds keep a warning tone.
  assert.equal(statusTone({ kind: "gap" }), "gap");
  assert.equal(statusTone({ kind: "ends-early" }), "warn");
  assert.equal(statusTone({ kind: "starts-late" }), "warn");
  assert.equal(statusTone({ kind: "complete" }), "ok");

  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const rule = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = css.match(new RegExp(`${escaped}\\s*[,{]`));
    assert.ok(match, `missing rule ${selector}`);
    const open = css.indexOf("{", match.index);
    return css.slice(open, css.indexOf("}", open));
  };
  // No tint, and a muted verdict rather than the warning or the missing red.
  const calm = rule(".coverage-status-row.calm");
  assert.match(calm, /background:\s*transparent/);
  assert.match(calm, /border-color:\s*transparent/);
  const verdict = rule(".coverage-status-row.calm .coverage-verdict");
  assert.match(verdict, /var\(--muted\)/);
  assert.ok(!/chart-missing/.test(verdict), "a quiet stretch must not borrow the warning red");
  // Nothing in the stylesheet tints a quiet row any more.
  assert.ok(!/\.coverage-status-row\.quiet\b/.test(css), "the old quiet tint must be gone");
});

/* ---------- the visible window: at most two years, then scroll ---------- */

/** Three full years, one file per month, so the span is unambiguous. */
function threeYears(card = "Amex") {
  const files = [];
  for (const year of [2024, 2025, 2026]) {
    for (let month = 1; month <= 12; month += 1) {
      files.push(steadyFile(card, `${year}-${String(month).padStart(2, "0")}`));
    }
  }
  return files;
}

test("a range under two years fits the width instead of scrolling", async () => {
  const { timelineWidth, MAX_VISIBLE_MONTHS } = await viewModule();
  const fit = timelineWidth({ width: 1105, monthCount: MAX_VISIBLE_MONTHS, labelWidth: 92 });
  assert.equal(fit.scrolls, false);
  assert.equal(fit.maxScroll, 0);
  // The plot takes whatever the container gives it.
  assert.equal(fit.plotW, 1105 - 92 - 8);
  assert.equal(fit.visibleMonths, MAX_VISIBLE_MONTHS);
});

test("a range wider than two years scrolls, with exactly two years on screen", async () => {
  const { timelineWidth, MAX_VISIBLE_MONTHS } = await viewModule();
  const width = 1105;
  const labelWidth = 92;
  const wide = timelineWidth({ width, monthCount: 36, labelWidth });
  assert.equal(wide.scrolls, true);
  assert.ok(wide.maxScroll > 0, "there must be something to scroll to");
  assert.equal(wide.visibleMonths, MAX_VISIBLE_MONTHS);
  // 36 months across a plot that is 24 months wide: the window is exactly two
  // years of time, and a third of the drawing is scrolled off.
  const usable = width - labelWidth - 8;
  assert.equal(wide.plotW, Math.round((usable * 36) / MAX_VISIBLE_MONTHS));
  assert.equal(wide.maxScroll, wide.plotW + labelWidth + 8 - width);
  // A month keeps the same width it would have had on a two-year chart.
  const twoYear = timelineWidth({ width, monthCount: MAX_VISIBLE_MONTHS, labelWidth });
  assert.ok(Math.abs(wide.plotW / 36 - twoYear.plotW / MAX_VISIBLE_MONTHS) < 0.6);
});

test("a three-year model reports that it scrolls, and keeps the whole span", async () => {
  const { coverageGeometry } = await viewModule();
  const model = buildCoverageModel({ files: threeYears() });
  assert.ok(model.months.length >= 36, `only ${model.months.length} months`);

  const geo = coverageGeometry(model, { width: 1105 });
  assert.equal(geo.scrolls, true);
  assert.ok(geo.maxScroll > 0);
  assert.ok(geo.width > 1105, "the drawing is wider than the container, so it scrolls");

  // Under the cap nothing scrolls, at either size.
  const year = buildCoverageModel({ files: ["2026-01", "2026-02", "2026-03"].map((m) => steadyFile("Amex", m)) });
  for (const width of [390, 1440]) {
    assert.equal(coverageGeometry(year, { width }).scrolls, false);
  }
});

test("scrolling never costs the bars their width, and ticks still thin out", async () => {
  const { coverageGeometry } = await viewModule();
  const model = buildCoverageModel({ files: threeYears() });
  for (const width of [390, 1440]) {
    const geo = coverageGeometry(model, { width });
    assert.equal(geo.scrolls, true);
    // Every tick stays inside the drawn plot, so the axis scrolls with the bars.
    for (const tick of geo.ticks) {
      assert.ok(tick.x >= geo.plotLeft - 0.5, `tick ${tick.label} starts before the plot`);
      assert.ok(tick.x <= geo.plotLeft + geo.plotW + 0.5, `tick ${tick.label} runs past the plot`);
    }
    // Ticks are thinned rather than doubled up, as on a short range.
    for (let i = 1; i < geo.ticks.length; i += 1) {
      assert.ok(geo.ticks[i].x - geo.ticks[i - 1].x > 8, "ticks must not collide when scrolled");
    }
    // The cap means a month is never a sliver, on a phone or a desktop.
    const perMonth = geo.plotW / model.months.length;
    assert.ok(perMonth >= 10, `a month is only ${perMonth.toFixed(1)}px wide`);
  }
});

test("a scrolled chart keeps its month labels legible by adding the year", async () => {
  const { coverageGeometry } = await viewModule();
  const model = buildCoverageModel({ files: threeYears() });
  const geo = coverageGeometry(model, { width: 1105 });
  assert.equal(model.range.multiYear, true);
  // Across three years "Jan" alone is ambiguous, so the tick carries the year.
  assert.ok(geo.ticks.some((tick) => / \d{2}$/.test(tick.label)), "ticks should carry the year");
});

test("a scrolling chart pins its card names so no row is anonymous", () => {
  const source = readFileSync(new URL("../js/coverage_view.js", import.meta.url), "utf8");
  // Names move out of the scrolling SVG and into a fixed overlay, or they
  // would scroll away with the bars and leave coloured strips.
  assert.match(source, /if \(!geo\.scrolls\) \{[\s\S]{0,900}svg\.appendChild\(name\)/, "in-SVG names must be skipped when scrolling");
  assert.match(source, /coverage-sticky-labels/);
  assert.match(source, /if \(geo\.scrolls\) \{[\s\S]{0,300}coverage-sticky-label/);

  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.coverage-sticky-labels\s*\{[^}]*position:\s*absolute/);
  assert.match(css, /\.coverage-sticky-labels\s*\{[^}]*pointer-events:\s*none/, "the overlay must not eat taps on the bars");
  // The scroll container is the only thing that scrolls; the legend stays put.
  assert.match(css, /\.coverage-scroll\s*\{[^}]*overflow-x:\s*auto/);
});

test("the chart opens on the most recent months, not the oldest", () => {
  const source = readFileSync(new URL("../js/coverage_view.js", import.meta.url), "utf8");
  // The end of the data is what a visitor is usually looking for.
  assert.match(source, /scroller\.scrollLeft = scroller\.scrollWidth - scroller\.clientWidth/);
});
