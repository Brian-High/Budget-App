/** The default date range must be year-to-date and always have data behind it. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  isCurrentYearToDate,
  resolveYearToDate,
  ytdYear,
} from "../js/date_defaults.js";
import { resolvePreset } from "../js/date_ranges.js";
import { importStatementFiles } from "../js/import_mapping.js";

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function sampleRows() {
  return importStatementFiles(
    SAMPLE_FILES.map((name) => [name, readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8")]),
  ).transactions;
}

function rowsFor(dates) {
  return dates.map((transaction_date) => ({ transaction_date, amount: 10, card: "Amex", category: "Groceries" }));
}

test("year to date covers Jan 1 → today when the current year has data", () => {
  const rows = sampleRows();
  const range = resolveYearToDate({ rows, today: "2026-12-28" });
  assert.equal(range.start, "2026-01-01");
  assert.equal(range.end, "2026-12-28");
  assert.equal(range.label, "year to date");
  assert.equal(range.year, 2026);
  assert.equal(range.fallback, false);
  assert.ok(isCurrentYearToDate(range, "2026-12-28"));
});

test("year to date matches the preset it replaces when no data lies ahead of today", () => {
  const rows = rowsFor(["2026-01-02", "2026-02-14"]);
  for (const today of ["2026-03-15", "2026-07-04", "2026-12-28"]) {
    const range = resolveYearToDate({ rows, today });
    const preset = resolvePreset("ytd", today);
    assert.equal(range.start, preset.start, today);
    assert.equal(range.end, preset.end, today);
  }
});

test("the sample statements leave nothing outside the default range", () => {
  const rows = sampleRows();
  const range = resolveYearToDate({ rows, today: "2026-12-28" });
  const outside = rows.filter((row) => !range.containsIso(row.transaction_date));
  assert.deepEqual(outside, []);
});

test("a previous-year dataset falls back to its own year instead of showing nothing", () => {
  const rows = rowsFor(["2025-01-04", "2025-06-30", "2025-11-02"]);
  const range = resolveYearToDate({ rows, today: "2026-12-28" });
  assert.equal(range.year, 2025);
  assert.equal(range.start, "2025-01-01");
  assert.equal(range.end, "2025-11-02");
  assert.equal(range.label, "year to date (2025)");
  assert.equal(range.fallback, true);
  assert.equal(rows.filter((row) => !range.containsIso(row.transaction_date)).length, 0);
});

test("the newest year wins when several past years have data", () => {
  const rows = rowsFor(["2023-05-01", "2024-08-09", "2024-12-01", "2022-01-01"]);
  const range = resolveYearToDate({ rows, today: "2026-02-01" });
  assert.equal(range.year, 2024);
  assert.equal(range.start, "2024-01-01");
  assert.equal(range.end, "2024-12-01");
});

test("late December with only older data still resolves to that older year", () => {
  const rows = rowsFor(["2025-12-30"]);
  const range = resolveYearToDate({ rows, today: "2026-12-31" });
  assert.equal(range.year, 2025);
  assert.equal(range.end, "2025-12-30");
  assert.equal(range.fallback, true);
});

test("the first days of January do not produce an empty range", () => {
  const rows = rowsFor(["2025-12-28", "2025-12-30"]);
  for (const today of ["2026-01-01", "2026-01-02", "2026-01-03"]) {
    const range = resolveYearToDate({ rows, today });
    assert.equal(range.start, "2025-01-01", today);
    assert.equal(range.end, "2025-12-30", today);
    assert.equal(rows.filter((row) => !range.containsIso(row.transaction_date)).length, 0, today);
  }
});

test("a transaction dated after the clock (imported ahead) extends the end", () => {
  const rows = rowsFor(["2026-01-05", "2026-02-01"]);
  const range = resolveYearToDate({ rows, today: "2026-01-10" });
  assert.equal(range.start, "2026-01-01");
  assert.equal(range.end, "2026-02-01");
});

test("no data at all still yields a sane current-year range", () => {
  const range = resolveYearToDate({ rows: [], today: "2026-08-09" });
  assert.equal(range.start, "2026-01-01");
  assert.equal(range.end, "2026-08-09");
  assert.equal(range.fallback, false);
});

test("ytdYear prefers the current year and otherwise the newest data year", () => {
  assert.equal(ytdYear(rowsFor(["2026-02-02"]), "2026-12-28"), 2026);
  assert.equal(ytdYear(rowsFor(["2024-02-02", "2025-02-02"]), "2026-12-28"), 2025);
  assert.equal(ytdYear([], "2026-12-28"), 2026);
});

test("the default range only admits rows inside its bounds", () => {
  const rows = rowsFor(["2025-12-31", "2026-01-01", "2026-06-15", "2027-01-01"]);
  const range = resolveYearToDate({ rows, today: "2026-12-28" });
  const kept = rows.filter((row) => range.containsIso(row.transaction_date)).map((row) => row.transaction_date);
  assert.deepEqual(kept, ["2026-01-01", "2026-06-15"]);
});
