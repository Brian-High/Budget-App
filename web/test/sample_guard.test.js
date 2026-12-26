import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { decodeCsvBytes } from "../js/csv.js";
import { importStatementFiles } from "../js/import_mapping.js";
import {
  applyIncomingUploads,
  bundledSampleMap,
  filesAreOnlyBundledSamples,
  reconcileLoadedFiles,
  removeStatementFile,
  stripMixedBundledSamples,
} from "../js/sample_guard.js";

function sampleRecords() {
  return ["2026 Journey.csv", "2026 Discover.csv", "2026 Amex.csv"].map((name) => ({
    name,
    data: new Uint8Array(readFileSync(new URL(`../sample/${name}`, import.meta.url))),
  }));
}

function realAlbuquerqueCsv() {
  const text = [
    "Date,Description,Amount,Category",
    "01/12/2026,WHOLEFDS ABQ #10791,42.18,Merchandise-Groceries",
    "01/13/2026,SMITHS FOOD #4496 00ALBUQUE,31.07,Merchandise-Groceries",
    "01/14/2026,TRADER JOE S #167,27.55,Merchandise-Groceries",
    "",
  ].join("\n");
  return {
    name: "Account_activity.csv",
    data: new TextEncoder().encode(text),
    text,
  };
}

function importRecords(records) {
  return importStatementFiles(
    records.map((row) => [row.name, decodeCsvBytes(row.data)]),
    {},
  );
}

test("uploading a real CSV while in sample mode replaces sample data completely", () => {
  const samples = sampleRecords();
  const real = realAlbuquerqueCsv();
  const next = applyIncomingUploads({
    previousFiles: samples,
    previousMaps: {},
    incoming: [{ name: real.name, data: real.data }],
    sampleMode: true,
  });

  assert.equal(next.sampleMode, false);
  assert.equal(next.replacedSamples, true);
  assert.deepEqual(
    next.files.map((file) => file.name),
    ["Account_activity.csv"],
  );

  const result = importRecords(next.files);
  const descriptions = result.transactions.map((row) => row.description);
  assert.equal(result.transactions.length, 3);
  assert.ok(descriptions.includes("WHOLEFDS ABQ #10791"));
  assert.ok(descriptions.includes("SMITHS FOOD #4496 00ALBUQUE"));
  assert.ok(descriptions.includes("TRADER JOE S #167"));
  assert.equal(
    descriptions.some((text) => text.includes("TRADER JOE'S #512") || text.includes("COSTCO WHSE #441")),
    false,
  );
  assert.equal(
    result.transactions.some((row) => String(row.source_file).startsWith("2026 ")),
    false,
  );
});

test("mixed IndexedDB boot strips exact bundled samples and keeps real files", () => {
  const samples = sampleRecords();
  const bundled = bundledSampleMap(samples);
  const real = realAlbuquerqueCsv();
  const mixed = [samples[0], { name: real.name, data: real.data }, samples[2]];

  const cleaned = reconcileLoadedFiles(mixed, { "2026 Journey.csv": { card: "Journey" } }, bundled);
  assert.equal(cleaned.changed, true);
  assert.deepEqual(cleaned.removed.sort(), ["2026 Amex.csv", "2026 Journey.csv"]);
  assert.deepEqual(
    cleaned.files.map((file) => file.name),
    ["Account_activity.csv"],
  );
  assert.equal(cleaned.sampleMode, false);
  assert.deepEqual(cleaned.maps, {});

  const result = importRecords(cleaned.files);
  assert.equal(result.transactions.length, 3);
  assert.equal(
    result.transactions.some((row) => row.description.includes("TRADER JOE'S #512")),
    false,
  );
});

test("a real file named 2026 Journey.csv with different bytes is never stripped", () => {
  const samples = sampleRecords();
  const bundled = bundledSampleMap(samples);
  const impostorText = [
    "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit",
    "2026-01-12,2026-01-13,4412,WHOLEFDS ABQ #10791,Merchandise,42.18,",
    "2026-01-13,2026-01-14,4412,SMITHS FOOD #4496,Merchandise,31.07,",
    "",
  ].join("\n");
  const impostor = {
    name: "2026 Journey.csv",
    data: new TextEncoder().encode(impostorText),
  };
  const mixed = [impostor, samples[1]];

  const stripped = stripMixedBundledSamples(mixed, bundled);
  assert.equal(stripped.mixed, true);
  assert.deepEqual(stripped.removed, ["2026 Discover.csv"]);
  assert.equal(stripped.files.length, 1);
  assert.equal(stripped.files[0].name, "2026 Journey.csv");
  assert.equal(new TextDecoder().decode(stripped.files[0].data), impostorText);

  const onlyImpostor = reconcileLoadedFiles([impostor], {}, bundled);
  assert.equal(onlyImpostor.changed, false);
  assert.equal(onlyImpostor.sampleMode, false);
  assert.equal(filesAreOnlyBundledSamples([impostor], bundled), false);
});

test("removing one statement leaves the others in place", () => {
  const samples = sampleRecords();
  const next = removeStatementFile({
    files: samples,
    maps: { "2026 Amex.csv": { card: "Amex" }, "2026 Journey.csv": { card: "Journey" } },
    name: "2026 Amex.csv",
  });
  assert.deepEqual(
    next.files.map((file) => file.name),
    ["2026 Journey.csv", "2026 Discover.csv"],
  );
  assert.deepEqual(Object.keys(next.maps), ["2026 Journey.csv"]);
});
