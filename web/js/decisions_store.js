/** Keep the visitor's decisions in this browser, apart from the statements.
 *
 * Deliberately a second record in the same IndexedDB database, under its own
 * key: "Forget saved statements" deletes the statement bundle and leaves this
 * alone, so tidying up an old upload does not throw away a year of tuning.
 *
 * Small by design — a decision is a category name, a hidden flag and a short
 * snapshot, so the whole store is a few kilobytes of JSON and survives the
 * size limits that apply to the CSV bytes.
 */

import { normalizeDecisions, emptyDecisions } from "./decisions.js";

const DB_NAME = "budget-statement-memory";
const STORE = "bundle";
const KEY = "decisions";

export const DECISIONS_SAVE_FAILED =
  "Couldn't keep your changes in this browser. They still apply for this visit.";
export const DECISIONS_LOAD_FAILED =
  "Saved changes in this browser didn't look right, so they were ignored.";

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

function idbReq(mode, fn) {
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

/** Read the saved decisions, or an empty set when there are none. */
export async function loadDecisions() {
  try {
    const bundle = await idbReq("readonly", (store) => store.get(KEY));
    if (!bundle) return { status: "empty", decisions: emptyDecisions() };
    const { decisions, dropped } = normalizeDecisions(bundle.decisions || bundle);
    return { status: "loaded", decisions, dropped };
  } catch (err) {
    if (String(err?.message) === "unsupported" || !globalThis.indexedDB) {
      return { status: "unsupported", decisions: emptyDecisions() };
    }
    return { status: "error", decisions: emptyDecisions(), message: DECISIONS_LOAD_FAILED };
  }
}

/** Write the whole set. Returns a status the caller can report. */
export async function saveDecisions(decisions) {
  const { decisions: clean } = normalizeDecisions(decisions);
  try {
    await idbReq("readwrite", (store) =>
      store.put({ decisions: clean, revision: Date.now() }, KEY),
    );
    return { status: "saved" };
  } catch (err) {
    if (String(err?.message) === "unsupported") return { status: "unsupported" };
    return { status: "error", message: DECISIONS_SAVE_FAILED };
  }
}

/** Remove every decision. Only "Forget saved statements" would call this. */
export async function forgetDecisions() {
  try {
    await idbReq("readwrite", (store) => store.delete(KEY));
    return { status: "forgotten" };
  } catch {
    return { status: "error" };
  }
}
