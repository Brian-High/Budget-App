/** Cross-file de-duplication for statement imports.

Two exports of one account must count each charge once, while genuine repeats
inside a single file (two $5 coffees on one day) all survive. Mirrors
statement_dedupe.py.
*/

const SPECIFIC_LABEL_WORDS = [
  "quicksilver",
  "journey",
  "discover",
  "amex",
  "sapphire",
  "freedom",
  "venture",
  "savor",
  "blue cash",
];

const ISSUER_LABELS = [
  "capital one",
  "chase",
  "citi",
  "bank of america",
  "wells fargo",
  "us bank",
  "barclays",
  "synchrony",
  "american express",
];

/** Files need this many shared rows, and this share of the smaller file, to
 * count as overlapping exports of one account when no card number is present. */
export const OVERLAP_MIN_ROWS = 3;
export const OVERLAP_SHARE = 0.5;

/** Whole-file overlap needed before two files with no card number at all are
 * treated as the same statement. A coincidental match or two — two cards with
 * the same charge on the same day — stays two accounts. */
export const IDENTICAL_OVERLAP_SHARE = 0.9;

/** Card names that identify the issuer rather than the card itself. */
const ISSUER_ONLY_LABELS = new Set(ISSUER_LABELS);

/**
 * True when a label names a card (Quicksilver, Amex, Discover) rather than a
 * bank or a made-up filename. "chase.csv" and "export.csv" say nothing about
 * which card is inside, so they must not stop two files being compared.
 */
export function isSpecificCardLabel(card) {
  const label = String(card ?? "").trim().toLowerCase();
  if (!label || label === "account" || label === "unknown") return false;
  if (ISSUER_ONLY_LABELS.has(label)) return false;
  return SPECIFIC_LABEL_WORDS.some((word) => label.includes(word));
}

/**
 * The account a row belongs to, as far as "is this the same card" goes.
 *
 * A card number is the strongest signal and wins outright. Without one, a
 * specific card name (Quicksilver, Amex) still tells two files apart. A bare
 * issuer ("Capital One") or a filename-derived label says nothing about which
 * card it is, so it counts as unknown and lets the overlap tests decide.
 *
 * A bank account is never the same account as a card, even when the last four
 * digits happen to match: "Checking ••3756" and a card ending 3756 are two
 * different places for money to sit, so the kind is part of the identity.
 */
export function cardIdentity(card, last4, accountKind = "") {
  const kind = String(accountKind ?? "").trim() === "bank" ? "bank:" : "";
  const digits = normalizeLast4(last4);
  if (digits) return `${kind}#${digits}`;
  if (!isSpecificCardLabel(card)) return "";
  return `${kind}name:${String(card).trim().toLowerCase()}`;
}

function rowCardIdentity(row) {
  return cardIdentity(row?.card, row?.card_last4, row?.account_kind);
}

export function normalizeDescription(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function normalizeLast4(value) {
  const digits = String(value ?? "").replace(/\D+/g, "");
  return digits ? digits.slice(-4) : "";
}

/** Date, amount, and description; the card label is deliberately left out so
 * the same charge in a "Capital One" export and a "Quicksilver" export match. */
export function transactionMatchKey(row) {
  const amount = Number(row?.amount);
  const money = Number.isFinite(amount) ? amount.toFixed(2) : String(row?.amount ?? "");
  return [
    String(row?.transaction_date ?? "").slice(0, 10),
    money,
    normalizeDescription(row?.description),
  ].join("\u0001");
}

/** Higher wins when one account has several labels (Quicksilver beats Capital One). */
export function accountLabelScore(label, { explicit = false } = {}) {
  if (explicit) return 1000;
  const text = String(label ?? "").trim().toLowerCase();
  if (!text || text === "account" || text === "unknown") return 0;
  if (SPECIFIC_LABEL_WORDS.some((word) => text.includes(word))) return 100;
  if (ISSUER_LABELS.includes(text)) return 10;
  if (/^\d{2,4}$/.test(text)) return 5;
  return 60;
}

function baseKeyCounts(rows) {
  const counts = new Map();
  for (const row of rows || []) {
    const key = transactionMatchKey(row);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

/** Number of rows the two lists share, counting repeats (a multiset match). */
export function rowsOverlapCount(left, right) {
  const a = baseKeyCounts(left);
  const b = baseKeyCounts(right);
  let shared = 0;
  for (const [key, count] of a) {
    const other = b.get(key);
    if (other) shared += Math.min(count, other);
  }
  return shared;
}

/** Shared rows whose card identity does not contradict, for the overlap tests.
 *
 * A row that names no card matches anything, so a generic export still lines
 * up with the card-named export of the same statement. Two rows that name
 * different cards are never shared.
 */
export function rowsOverlapCountMatchingCard(left, right) {
  const bucket = (rows) => {
    const counts = new Map();
    for (const row of rows || []) {
      const key = transactionMatchKey(row);
      const byCard = counts.get(key) || new Map();
      const identity = rowCardIdentity(row);
      byCard.set(identity, (byCard.get(identity) || 0) + 1);
      counts.set(key, byCard);
    }
    return counts;
  };
  const a = bucket(left);
  const b = bucket(right);
  let shared = 0;
  for (const [key, leftCards] of a) {
    const rightCards = b.get(key);
    if (!rightCards) continue;
    const total = (cards) => [...cards.values()].reduce((sum, count) => sum + count, 0);
    const named = (cards) => [...cards.keys()].filter(Boolean);
    const leftNamed = named(leftCards);
    const rightNamed = named(rightCards);
    // Both sides name cards and none agree: not the same charge.
    if (leftNamed.length && rightNamed.length && !leftNamed.some((id) => rightCards.has(id))) {
      continue;
    }
    shared += Math.min(total(leftCards), total(rightCards));
  }
  return shared;
}

function last4Sets(files) {
  return files.map(
    (file) =>
      new Set(
        (file.rows || [])
          .map((row) => normalizeLast4(row.card_last4))
          .filter(Boolean),
      ),
  );
}

/** Card identities a file speaks for. Empty means the file never says. */
function fileCardIdentities(file) {
  const seen = new Set();
  for (const row of file?.rows || []) {
    const identity = rowCardIdentity(row);
    if (identity) seen.add(identity);
  }
  return seen;
}

/** True when both files name cards and no card is shared. */
function namedCardsDisagree(left, right) {
  const a = fileCardIdentities(left);
  const b = fileCardIdentities(right);
  if (!a.size || !b.size) return false;
  for (const identity of a) {
    if (b.has(identity)) return false;
  }
  return true;
}

/** The account kinds a file holds rows for. Empty means it holds none yet. */
function fileKinds(file) {
  const kinds = new Set();
  for (const row of file?.rows || []) {
    const kind = String(row?.account_kind ?? "").trim();
    if (kind) kinds.add(kind);
  }
  return kinds;
}

/** True when the two files are definitely of different kinds (a card and a bank). */
function fileKindsDiffer(left, right) {
  const a = fileKinds(left);
  const b = fileKinds(right);
  if (!a.size || !b.size) return false;
  for (const kind of a) {
    if (b.has(kind)) return false;
  }
  return true;
}

function findRoot(parent, index) {
  let root = index;
  while (parent[root] !== root) root = parent[root];
  let walk = index;
  while (parent[walk] !== walk) {
    const next = parent[walk];
    parent[walk] = root;
    walk = next;
  }
  return root;
}

/** Group file indexes that hold the same account: shared card last-4, or a
 * large share of exactly matching rows when a file has no card number. */
export function groupStatementFiles(files) {
  const list = files || [];
  const parent = list.map((_, index) => index);
  const union = (left, right) => {
    const a = findRoot(parent, left);
    const b = findRoot(parent, right);
    if (a !== b) parent[b] = a;
  };
  const last4 = last4Sets(list);
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      // Two files of different kinds are never one account, even when a number
      // matches: a checking account and a card ending 3756 are not the same.
      if (fileKindsDiffer(list[i], list[j])) continue;
      if ([...last4[i]].some((value) => last4[j].has(value))) {
        union(i, j);
        continue;
      }
      // Two files that both name their cards are different cards unless a
      // number is shared, however similar one coincidental charge looks.
      if (last4[i].size && last4[j].size) continue;
      // Same rule for a card name with no number: "Amex" and "Journey" are
      // different cards, and an identical charge on both is not a duplicate.
      if (namedCardsDisagree(list[i], list[j])) continue;
      const rowsA = list[i].rows || [];
      const rowsB = list[j].rows || [];
      const small = Math.min(rowsA.length, rowsB.length);
      if (!small) continue;
      const shared = rowsOverlapCountMatchingCard(rowsA, rowsB);
      // Two files that are the same statement share nearly everything. A
      // single coincidental charge is not enough, however identical it looks.
      const identical = shared === rowsA.length && shared === rowsB.length;
      if (identical || (shared >= OVERLAP_MIN_ROWS && shared / small >= OVERLAP_SHARE)) {
        union(i, j);
      }
    }
  }
  const groups = new Map();
  for (let index = 0; index < list.length; index += 1) {
    const root = findRoot(parent, index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(index);
  }
  return [...groups.values()];
}

export function dominantLabel(rows) {
  const counts = new Map();
  for (const row of rows || []) {
    const label = String(row.card || "").trim();
    if (!label) continue;
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  let best = "";
  let bestCount = 0;
  for (const [label, count] of counts) {
    if (count > bestCount) {
      best = label;
      bestCount = count;
    }
  }
  return best;
}

function relabelGroup(list, group) {
  const scored = group.map((index) => ({
    index,
    score: accountLabelScore(list[index].label, { explicit: list[index].explicit }),
  }));
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const fallback = scored.length ? list[scored[0].index].label : "Account";
  const perLast4 = new Map();
  for (const index of group) {
    const file = list[index];
    const score = accountLabelScore(file.label, { explicit: file.explicit });
    for (const row of file.rows) {
      const last4 = normalizeLast4(row.card_last4);
      if (!last4) continue;
      const current = perLast4.get(last4);
      if (!current || score > current.score || (score === current.score && index < current.index)) {
        perLast4.set(last4, { score, label: file.label, index });
      }
    }
  }
  for (const index of group) {
    const file = list[index];
    file.rows = file.rows.map((row) => {
      const last4 = normalizeLast4(row.card_last4);
      const chosen = last4 ? perLast4.get(last4) : null;
      const card = (chosen ? chosen.label : fallback) || row.card;
      return card === row.card ? row : { ...row, card };
    });
  }
}

function withDetails(kept, duplicate, others = []) {
  let updated = kept;
  if (duplicate) {
    if (!updated.category && duplicate.category) updated = { ...updated, category: duplicate.category };
    if (!updated.posted_date && duplicate.posted_date) updated = { ...updated, posted_date: duplicate.posted_date };
  }
  // A bank's running balance comes from whichever export of this account
  // carried it, even when the copy that won the dedupe had no balance column.
  if (!updated.balance) {
    const withBalance = others.find((entry) => entry.row?.balance);
    if (withBalance) updated = { ...updated, balance: withBalance.row.balance };
  }
  return updated;
}

function compareTransactions(a, b) {
  for (const key of ["transaction_date", "card", "description", "amount"]) {
    if (a[key] < b[key]) return -1;
    if (a[key] > b[key]) return 1;
  }
  return 0;
}

/** Split one key's rows into card-compatible clusters.

 * Two charges that look identical but sit on different cards are different
 * charges, so they must never cancel each other out. A row that says nothing
 * about its card joins any cluster, so an export without a card column still
 * matches the same charge from a file that has one.
 */
function splitByCard(entries) {
  const parent = entries.map((_, index) => index);
  const find = (index) => {
    while (parent[index] !== index) index = parent[index];
    return index;
  };
  const identity = (entry) => cardIdentity(entry.row?.card, entry.last4, entry.row?.account_kind);
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const left = identity(entries[i]);
      const right = identity(entries[j]);
      const compatible = !left || !right || left === right;
      if (compatible) {
        const a = find(i);
        const b = find(j);
        if (a !== b) parent[b] = a;
      }
    }
  }
  const clusters = new Map();
  entries.forEach((entry, index) => {
    const root = find(index);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(entry);
  });
  return [...clusters.values()];
}

/** Dedupe the parsed rows of every file, keeping intra-file repeats.

 * Rows match across files on date, amount, and normalized description (plus
 * card number when both sides have one). For each match, the number of copies
 * kept is the largest count any one file reports, so two $5 coffees listed
 * twice in one export still count twice, while the same export saved under two
 * names counts once.

 * ``files`` is ``[{ name, rows, label, explicit }]``. Returns the merged rows
 * plus, per file, how many of its rows were already present in another file.
 */
export function dedupeStatementFiles(files) {
  const list = (files || []).map((file, index) => ({
    name: String(file?.name ?? ""),
    rows: (file?.rows || []).map((row) => ({ ...row })),
    label: String(file?.label || dominantLabel(file?.rows) || "Account"),
    explicit: Boolean(file?.explicit),
    index,
  }));
  const groups = groupStatementFiles(list);
  for (const group of groups) relabelGroup(list, group);

  const stats = new Map(
    list.map((file) => [
      file.index,
      {
        name: file.name,
        label: file.label,
        accounts: [],
        kept: 0,
        skipped: 0,
        duplicate_of: "",
        redundant: false,
        rows: [],
      },
    ]),
  );
  const merged = [];

  for (const group of groups) {
    const ordered = [...group].sort((a, b) => {
      const scoreA = accountLabelScore(list[a].label, { explicit: list[a].explicit });
      const scoreB = accountLabelScore(list[b].label, { explicit: list[b].explicit });
      return scoreB - scoreA || a - b;
    });
    const rank = new Map(ordered.map((index, position) => [index, position]));
    const groupRows = group.flatMap((index) => list[index].rows);
    const groupLabel = dominantLabel(groupRows) || list[ordered[0]].label || "Account";
    for (const index of group) {
      const stat = stats.get(index);
      stat.label = groupLabel;
      stat.accounts = [...new Set(list[index].rows.map((row) => row.card))].sort();
      if (!stat.accounts.length) stat.accounts = [groupLabel];
    }

    // Group every row of the account by its match key.
    const byKey = new Map();
    for (const index of ordered) {
      for (const row of list[index].rows) {
        const key = transactionMatchKey(row);
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push({ row, fileIndex: index, last4: normalizeLast4(row.card_last4) });
      }
    }

    for (const entries of byKey.values()) {
      for (const cluster of splitByCard(entries)) {
        const counts = new Map();
        for (const entry of cluster) {
          counts.set(entry.fileIndex, (counts.get(entry.fileIndex) || 0) + 1);
        }
        // The file with the most copies of this charge is the one telling the
        // truth about how many times it happened; the rest only repeat it.
        let remaining = Math.max(...counts.values());
        const keepByFile = new Map();
        const files = [...counts.keys()].sort((a, b) => rank.get(a) - rank.get(b));
        for (const fileIndex of files) {
          const kept = Math.min(counts.get(fileIndex), remaining);
          keepByFile.set(fileIndex, kept);
          remaining -= kept;
        }
        const keptRows = new Map();
        const skippedRows = new Map();
        for (const entry of cluster) {
          const bucket = keptRows.get(entry.fileIndex) || [];
          const limit = keepByFile.get(entry.fileIndex) || 0;
          if (bucket.length < limit) {
            bucket.push(entry.row);
            keptRows.set(entry.fileIndex, bucket);
          } else {
            const spill = skippedRows.get(entry.fileIndex) || [];
            spill.push(entry.row);
            skippedRows.set(entry.fileIndex, spill);
          }
        }
        for (const fileIndex of files) {
          const stat = stats.get(fileIndex);
          const kept = keptRows.get(fileIndex) || [];
          const skipped = skippedRows.get(fileIndex) || [];
          kept.forEach((row, position) => {
            const mergedRow = withDetails(row, skipped[position], cluster);
            stat.kept += 1;
            stat.rows.push(mergedRow);
            merged.push(mergedRow);
          });
          for (const row of skipped.slice(kept.length)) {
            stat.skipped += 1;
            if (!stat.duplicate_of) {
              const other = files.find((index) => index !== fileIndex && (keepByFile.get(index) || 0) > 0);
              stat.duplicate_of = other != null ? list[other].name : "";
            }
          }
        }
      }
    }
  }

  const result = [...stats.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const info of result) {
    info.redundant = info.skipped > 0 && info.kept === 0;
  }
  merged.sort(compareTransactions);
  return { transactions: merged, files: result };
}

/** A stable fingerprint of a file's parsed rows, used to spot a re-upload. */
export function rowsSignature(rows) {
  const parts = (rows || []).map((row) =>
    [
      String(row.transaction_date ?? "").slice(0, 10),
      Number(row.amount).toFixed(2),
      normalizeDescription(row.description),
      normalizeLast4(row.card_last4),
      String(row.account_kind ?? "") === "bank" ? "bank" : "",
    ].join("\u0001"),
  );
  parts.sort();
  return parts.join("\u0002");
}

/**
 * The identity a per-charge decision is filed under.
 *
 * Date, amount, description and card, plus an ordinal for the rare case of two
 * genuinely identical charges on one card the same day. The card is part of it
 * on purpose: the same charge on two cards is two charges, and a change made
 * to one must not follow the other.
 *
 * Stable across a re-upload, a renamed file, and adding or removing other
 * files, because every part of it comes from the row itself and the ordinal
 * counts rows that are identical in all four parts.
 */
export function transactionId(row) {
  return [
    String(row?.transaction_date ?? "").slice(0, 10),
    Number(row?.amount).toFixed(2),
    normalizeDescription(row?.description),
    cardIdentity(row?.card, row?.card_last4, row?.account_kind),
  ].join("\u0001");
}

/**
 * Attach ``tx_id`` to every row, numbering repeats of one identity in order.
 *
 * Call this once, after dedupe and before any aggregation, so the number a
 * decision was saved under is the number it is looked up by later. Rows are
 * sorted first so the numbering does not depend on the order files were
 * picked: two identical charges are interchangeable, and either one can carry
 * the decision.
 */
export function assignTransactionIds(rows) {
  const ordered = [...(rows || [])].sort(compareTransactions);
  const seen = new Map();
  return ordered.map((row) => {
    const base = transactionId(row);
    const ordinal = seen.get(base) || 0;
    seen.set(base, ordinal + 1);
    return { ...row, tx_id: `${base}\u0001${ordinal}` };
  });
}
