/** Keep bundled sample CSVs from mixing with a visitor's real uploads. */

export const SAMPLE_FILE_NAMES = [
  "2026 Journey.csv",
  "2026 Discover.csv",
  "2026 Amex.csv",
  "2026 Checking.csv",
];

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

/** A file whose bytes match an already-saved file under another name. */
export function findSameContentFile(files, incoming) {
  for (const file of files || []) {
    if (!file || file.name === incoming?.name) continue;
    if (bytesEqual(file.data, incoming.data)) return file;
  }
  return null;
}

export function applyIncomingUploads({ previousFiles, previousMaps, incoming, sampleMode }) {
  if (sampleMode) {
    return {
      files: [...(incoming || [])],
      maps: {},
      sampleMode: false,
      replacedSamples: true,
      skipped: [],
    };
  }
  const accepted = [];
  const skipped = [];
  for (const file of incoming || []) {
    const same = findSameContentFile([...(previousFiles || []), ...accepted], file);
    if (same) skipped.push({ name: file.name, existing: same.name });
    else accepted.push(file);
  }
  const files = mergeStatementFiles(previousFiles, accepted);
  return {
    files,
    maps: pruneMaps(previousMaps, files),
    sampleMode: false,
    replacedSamples: false,
    skipped,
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

/** Drop saved files whose bytes duplicate another saved file under a new name.
 *
 * ``score`` ranks a file name; the higher-scoring name (a named card such as
 * Quicksilver over a generic download) is the copy that stays.
 */
export function dropDuplicateContentFiles({ files, maps, score }) {
  const rank = typeof score === "function" ? score : () => 0;
  const kept = [];
  const removed = [];
  const carried = {};
  for (const file of files || []) {
    const same = kept.find((row) => bytesEqual(row.data, file.data));
    if (!same) {
      kept.push(file);
      continue;
    }
    if (rank(file.name) > rank(same.name)) {
      const index = kept.indexOf(same);
      kept[index] = file;
      removed.push(same.name);
      if (maps?.[same.name] && !maps[file.name]) carried[file.name] = maps[same.name];
    } else {
      removed.push(file.name);
    }
  }
  const nextMaps = pruneMaps({ ...(maps || {}), ...carried }, kept);
  return { files: kept, maps: nextMaps, removed };
}

export function shouldPersistStatements(sampleMode) {
  return !sampleMode;
}
