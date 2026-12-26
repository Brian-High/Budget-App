/** Keep bundled sample CSVs from mixing with a visitor's real uploads. */

export const SAMPLE_FILE_NAMES = ["2026 Journey.csv", "2026 Discover.csv", "2026 Amex.csv"];

export const SAMPLE_BANNER =
  "Viewing sample statements — upload your own CSVs to replace them";

export function bytesEqual(left, right) {
  const a = left instanceof Uint8Array ? left : new Uint8Array(left || []);
  const b = right instanceof Uint8Array ? right : new Uint8Array(right || []);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function bundledSampleMap(records) {
  const bundled = {};
  for (const record of records || []) {
    if (!record?.name || record.data == null) continue;
    bundled[record.name] = record.data instanceof Uint8Array ? record.data : new Uint8Array(record.data);
  }
  return bundled;
}

export function isExactBundledSample(file, bundledByName) {
  if (!file?.name || !bundledByName) return false;
  const bundled = bundledByName[file.name];
  if (!bundled) return false;
  return bytesEqual(file.data, bundled);
}

export function filesAreOnlyBundledSamples(files, bundledByName) {
  if (!Array.isArray(files) || !files.length) return false;
  return files.every((file) => isExactBundledSample(file, bundledByName));
}

export function stripMixedBundledSamples(files, bundledByName) {
  const list = Array.isArray(files) ? files : [];
  const samples = [];
  const real = [];
  for (const file of list) {
    if (isExactBundledSample(file, bundledByName)) samples.push(file);
    else real.push(file);
  }
  if (samples.length && real.length) {
    return {
      files: real,
      removed: samples.map((file) => file.name),
      mixed: true,
    };
  }
  return { files: list, removed: [], mixed: false };
}

export function pruneMaps(maps, files) {
  const kept = new Set((files || []).map((file) => file.name));
  return Object.fromEntries(Object.entries(maps || {}).filter(([name]) => kept.has(name)));
}

export function mergeStatementFiles(previous, incoming) {
  const incomingByName = Object.fromEntries((incoming || []).map((row) => [row.name, row]));
  const merged = [];
  const seen = new Set();
  for (const row of previous || []) {
    merged.push(incomingByName[row.name] || row);
    seen.add(row.name);
  }
  for (const row of incoming || []) {
    if (!seen.has(row.name)) {
      merged.push(row);
      seen.add(row.name);
    }
  }
  return merged;
}

export function applyIncomingUploads({ previousFiles, previousMaps, incoming, sampleMode }) {
  if (sampleMode) {
    return {
      files: [...(incoming || [])],
      maps: {},
      sampleMode: false,
      replacedSamples: true,
    };
  }
  const files = mergeStatementFiles(previousFiles, incoming);
  return {
    files,
    maps: pruneMaps(previousMaps, files),
    sampleMode: false,
    replacedSamples: false,
  };
}

export function removeStatementFile({ files, maps, name }) {
  const nextFiles = (files || []).filter((file) => file.name !== name);
  return {
    files: nextFiles,
    maps: pruneMaps(maps, nextFiles),
  };
}

export function reconcileLoadedFiles(files, maps, bundledByName) {
  const cleaned = stripMixedBundledSamples(files, bundledByName);
  const nextMaps = pruneMaps(maps, cleaned.files);
  return {
    files: cleaned.files,
    maps: nextMaps,
    sampleMode: filesAreOnlyBundledSamples(cleaned.files, bundledByName),
    changed: cleaned.mixed,
    removed: cleaned.removed,
  };
}

export function shouldPersistStatements(sampleMode) {
  return !sampleMode;
}
