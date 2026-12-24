/** Remember uploaded statement CSVs in this browser only (IndexedDB). */

const DB_NAME = "budget-statement-memory";
const STORE = "bundle";
const KEY = "current";
export const MAX_FILES = 50;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const MAX_NAME = 180;

export const TOO_BIG =
  "These files are too large to keep in this browser. They still work for this visit.";
export const BAD_SAVE = "Couldn't keep a copy in this browser. They still work for this visit.";
export const BAD_LOAD = "Saved statements in this browser didn't look right, so they were removed.";
export const UNSUPPORTED = "This browser couldn't keep a private copy. Upload again next visit.";
export const FORGET_FAILED = "Couldn't remove the saved copy in this browser.";

function openDb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error("unsupported"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("idb"));
  });
}

function idbReq(store, mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export function safeCsvName(name) {
  if (typeof name !== "string") return false;
  if (name !== name.trim()) return false;
  if (name.length < 5 || name.length > MAX_NAME) return false;
  if (!name.toLowerCase().endsWith(".csv")) return false;
  if (name.includes("/") || name.includes("\\") || name === "." || name === "..") return false;
  return [...name].every((ch) => ch.charCodeAt(0) >= 32);
}

function bytesToB64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function b64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function encodeFiles(records) {
  if (!Array.isArray(records) || !records.length || records.length > MAX_FILES) {
    throw new Error(records?.length > MAX_FILES ? TOO_BIG : BAD_SAVE);
  }
  const encoded = [];
  const seen = new Set();
  let total = 0;
  for (const record of records) {
    const name = record?.name;
    const data = record?.data;
    if (!safeCsvName(name) || seen.has(name)) throw new Error(BAD_SAVE);
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length > MAX_FILE_BYTES || total + bytes.length > MAX_TOTAL_BYTES) {
      throw new Error(TOO_BIG);
    }
    total += bytes.length;
    seen.add(name);
    encoded.push({ name, b64: bytesToB64(bytes) });
  }
  return encoded;
}

export function decodeStoredFiles(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_FILES) throw new Error(BAD_LOAD);
  const decoded = [];
  const seen = new Set();
  let total = 0;
  for (const item of raw) {
    const name = item?.name;
    const blob = item?.b64;
    if (!safeCsvName(name) || seen.has(name) || typeof blob !== "string") throw new Error(BAD_LOAD);
    let data;
    try {
      data = b64ToBytes(blob);
    } catch {
      throw new Error(BAD_LOAD);
    }
    if (data.length > MAX_FILE_BYTES || total + data.length > MAX_TOTAL_BYTES) {
      throw new Error(BAD_LOAD);
    }
    total += data.length;
    seen.add(name);
    decoded.push({ name, data });
  }
  return decoded;
}

export async function loadMemory() {
  try {
    const bundle = await idbReq(STORE, "readonly", (store) => store.get(KEY));
    if (!bundle) return { status: "empty" };
    const files = decodeStoredFiles(bundle.files);
    return { status: "loaded", files, maps: bundle.maps || {}, revision: bundle.revision || 0 };
  } catch (err) {
    if (String(err.message) === "unsupported" || !globalThis.indexedDB) {
      return { status: "unsupported" };
    }
    if (String(err.message) === BAD_LOAD) return { status: "rejected" };
    return { status: "error" };
  }
}

export async function saveMemory({ files, maps, revision }) {
  try {
    const encoded = encodeFiles(files);
    await idbReq(STORE, "readwrite", (store) =>
      store.put({ files: encoded, maps: maps || {}, revision: revision || 0 }, KEY),
    );
    return { status: "saved", revision: revision || 0 };
  } catch (err) {
    return { status: "error", message: String(err.message || BAD_SAVE) };
  }
}

export async function forgetMemory() {
  try {
    await idbReq(STORE, "readwrite", (store) => store.delete(KEY));
    return { status: "forgotten" };
  } catch {
    return { status: "error" };
  }
}
