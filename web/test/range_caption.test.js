/** Labels and captions must describe the range that was actually applied. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { resolveYearToDate } from "../js/date_defaults.js";
import { resolvePreset } from "../js/date_ranges.js";
import { importStatementFiles } from "../js/import_mapping.js";
import { categoryTitle, rangeCaption, ytdNote } from "../js/range_caption.js";

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function sampleRows() {
  return importStatementFiles(
    SAMPLE_FILES.map((name) => [name, readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8")]),
  ).transactions;
}

test("the year-to-date caption spells out the bounds it applies", () => {
  const range = resolveYearToDate({ rows: sampleRows(), today: "2026-12-28" });
  assert.equal(rangeCaption(range), "year to date (Jan 1 – 2026-12-28)");
});

test("the fallback caption names the year it fell back to", () => {
  const range = resolveYearToDate({ rows: [{ transaction_date: "2025-04-01" }], today: "2026-12-28" });
  assert.equal(rangeCaption(range), "year to date (2025) (Jan 1 – 2025-04-01)");
  assert.equal(categoryTitle(range), "Spending by category (year to date (2025))");
});

test("the year-to-date note says today or the exact end date", () => {
  const current = resolveYearToDate({ rows: sampleRows(), today: "2026-12-28" });
  assert.equal(ytdNote(current, "2026-12-28"), "Jan 1, 2026 through today.");
  const past = resolveYearToDate({ rows: [{ transaction_date: "2025-04-01" }], today: "2026-12-28" });
  assert.equal(ytdNote(past, "2026-12-28"), "No 2026 transactions yet, so this shows all of 2025.");
});

test("the chart title matches the applied preset", () => {
  const rows = sampleRows();
  const ytd = resolveYearToDate({ rows, today: "2026-12-28" });
  assert.equal(categoryTitle(ytd), "Spending by category (year to date)");
  const lastMonth = resolvePreset("last_month", "2026-12-28");
  assert.equal(categoryTitle(lastMonth), "Spending by category (2026-11-01 – 2026-11-30)");
  const all = resolvePreset("all", "2026-12-28");
  assert.equal(categoryTitle(all), "Spending by category");
  assert.equal(categoryTitle(ytd, { fallback: "Average monthly spend by category" }), "Average monthly spend by category (year to date)");
});

test("no range means all time, never a blank caption", () => {
  assert.equal(rangeCaption(null), "");
  assert.equal(rangeCaption(resolvePreset("all", "2026-12-28")), "all time");
  assert.equal(ytdNote(resolvePreset("all", "2026-12-28"), "2026-12-28"), "");
});
