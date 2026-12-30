/** Labels and captions must describe the range that was actually applied. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { resolveYearToDate } from "../js/date_defaults.js";
import { resolvePreset } from "../js/date_ranges.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { humanDate, rangeCaption, ytdFallbackNote } from "../js/range_caption.js";

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function sampleRows() {
  return importStatementFiles(
    SAMPLE_FILES.map((name) => [name, readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8")]),
  ).transactions;
}

test("one human date format, never raw ISO", () => {
  assert.equal(humanDate("2026-01-01"), "Jan 1, 2026");
  assert.equal(humanDate("2026-12-30"), "Dec 30, 2026");
  assert.equal(humanDate("nonsense"), "nonsense");
});

test("the year-to-date caption reads like a person wrote it", () => {
  const range = resolveYearToDate({ rows: sampleRows(), today: "2026-12-28" });
  assert.equal(rangeCaption(range, { today: "2026-12-28" }), "Jan 1, 2026 through today");
  // With no "today" supplied the end date is spelled out rather than guessed.
  assert.equal(rangeCaption(range), "Jan 1, 2026 – Dec 28, 2026");
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(rangeCaption(range)), "no ISO dates in the caption");
});

test("the fallback caption names the year it fell back to", () => {
  const range = resolveYearToDate({ rows: [{ transaction_date: "2025-04-01" }], today: "2026-12-28" });
  assert.equal(rangeCaption(range), "Jan 1, 2025 – Apr 1, 2025");
});

test("a finished range reads as two human dates", () => {
  const lastMonth = resolvePreset("last_month", "2026-12-28");
  assert.equal(rangeCaption(lastMonth), "Nov 1, 2026 – Nov 30, 2026");
  assert.equal(rangeCaption(resolvePreset("all", "2026-12-28")), "all time");
});

test("the only note left is the year fallback; a plain year-to-date is not restated", () => {
  const current = resolveYearToDate({ rows: sampleRows(), today: "2026-12-28" });
  assert.equal(ytdFallbackNote(current), "");
  const past = resolveYearToDate({ rows: [{ transaction_date: "2025-04-01" }], today: "2026-12-28" });
  assert.equal(ytdFallbackNote(past), "No transactions yet this year, so this shows all of 2025.");
  assert.equal(ytdFallbackNote(null), "");
});

test("no range means all time, never a blank caption", () => {
  assert.equal(rangeCaption(null), "");
  assert.equal(ytdFallbackNote(resolvePreset("all", "2026-12-28")), "");
});
