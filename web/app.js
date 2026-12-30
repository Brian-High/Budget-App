/** Static budget dashboard. All parsing and charts run in this browser. */

import {
  cardSetFromSelection,
  filtersAreActive as computeFiltersAreActive,
  matchingSpendRows,
  resolveSelectedCards,
} from "./js/chart_filters.js";
import { decodeCsvBytes } from "./js/csv.js";
import { resolveDateRange, resolvePreset } from "./js/date_ranges.js";
import { resolveYearToDate } from "./js/date_defaults.js";
import { rangeCaption as rangeCaptionFor, ytdFallbackNote } from "./js/range_caption.js";
import {
  NONE_LABEL,
  TARGET_FIELDS,
  accountNameForFile,
  accountNameFromFilename,
  fileMapping,
  importStatementFiles,
  mappingIsComplete,
  suggestColumns,
} from "./js/import_mapping.js";
import { loadRules, setRules } from "./js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  aggregate,
  categoriesRolledIntoOther,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "./js/plot_categories.js";
import {
  dropEdgePartialMonths as dropEdgeCards,
  loadMonthlyByCard,
} from "./js/plot_spending.js";
import { buildAveragesChartModel, buildCardChartModel, buildCategoryChartModel } from "./js/chart_models.js";
import { mountAveragesCharts, mountCardCharts, mountCategoryCharts, resetDrillState } from "./js/chart_view.js";
import { cardSpendTransactions, keepMonths } from "./js/drilldown.js";
import { buildSpendAnalyzerModel } from "./js/spend_analyzer.js";
import { analyzerTxRows, bindSpendAnalyzer, spendAnalyzerHtml } from "./js/spend_analyzer_view.js";
import { applyPaletteToCss } from "./js/palette.js";
import { TX_PAGE_SIZE, transactionListHtml } from "./js/tx_list.js";
import { accountLabelScore } from "./js/dedupe.js";
import {
  BAD_LOAD,
  BAD_SAVE,
  FORGET_FAILED,
  UNSUPPORTED,
  forgetMemory,
  loadMemory,
  saveMemory,
} from "./js/statement_memory.js";
import {
  SAMPLE_BANNER,
  applyIncomingUploads,
  bundledSampleMap,
  dropDuplicateContentFiles,
  filesAreOnlyBundledSamples,
  reconcileLoadedFiles,
  removeStatementFile,
  shouldPersistStatements,
} from "./js/sample_guard.js";

const PRESET_LABELS = {
  all: "All time",
  last_month: "Last month",
  last_3_months: "Last 3 months",
  ytd: "Year to date",
  last_year: "Last year",
  custom: "Custom",
};

/** One name per view, used by both the desktop rail and the mobile tabs. */
const PAGES = ["Category", "Cards", "Averages", "Statements"];
const SAMPLE_FILES = [
  "sample/2026 Journey.csv",
  "sample/2026 Discover.csv",
  "sample/2026 Amex.csv",
];
const MOBILE_CHART = 768;

/** Plain-language names for the three categorization modes. */
const CATEGORY_MODES = [
  ["merchant", "Smart (recommended)"],
  ["bank", "Bank's categories"],
  ["raw", "Exactly as written"],
];

function isoToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

const state = {
  showUpload: false,
  page: "Category",
  files: [],
  maps: {},
  importResult: null,
  uploadNotice: [],
  memoryError: "",
  revision: 0,
  preset: "ytd",
  customFrom: `${new Date().getFullYear()}-01-01`,
  customTo: isoToday(),
  selectedCards: null,
  catMode: "merchant",
  avgMode: "merchant",
  catTopN: 8,
  avgTopN: 8,
  maWindow: 3,
  showAdvanced: false,
  editFile: "",
  sampleMode: false,
  bundledSamples: {},
  filtersOpen: false,
  addOpen: false,
  cardBarMode: "auto",
  expandedCategory: null,
  inspect: null,
  txSort: "date",
  txShown: TX_PAGE_SIZE,
  hiddenSeries: [],
  highlightSeries: null,
  analyzerMonth: null,
  analyzerTab: "category",
  analyzerAll: false,
  analyzerRow: null,
  analyzerMonthOpen: false,
  analyzerYear: null,
  parsedRows: [],
  ytdRange: null,
};

const app = document.getElementById("app");

function money(n) {
  return `$${Number(n).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function moneyExact(n) {
  const value = Number(n);
  const abs = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value < 0) return `−$${abs}`;
  return `$${abs}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function uniqueName(name, seen) {
  if (!seen[name]) {
    seen[name] = 1;
    return name;
  }
  seen[name] += 1;
  const dot = name.lastIndexOf(".");
  const stem = dot >= 0 ? name.slice(0, dot) : name;
  const suffix = dot >= 0 ? name.slice(dot) : "";
  return `${stem} (${seen[name]})${suffix}`;
}

async function filesFromList(fileList) {
  const seen = {};
  const records = [];
  for (const file of fileList) {
    const name = uniqueName(file.name, seen);
    const data = new Uint8Array(await file.arrayBuffer());
    records.push({ name, data });
  }
  return records;
}

function parseRows() {
  if (!state.files.length) {
    state.importResult = null;
    return [];
  }
  const files = state.files.map((item) => [item.name, decodeCsvBytes(item.data)]);
  const result = importStatementFiles(files, state.maps);
  state.importResult = result;
  return result.transactions;
}

function currentRange() {
  if (state.preset === "custom") {
    return resolveDateRange({ start: state.customFrom, end: state.customTo });
  }
  if (state.preset === "ytd") {
    if (!state.ytdRange) state.ytdRange = resolveYearToDate({ rows: state.parsedRows || [] });
    return state.ytdRange;
  }
  return resolvePreset(state.preset);
}

/** Re-anchor the year-to-date default whenever the data changes. */
function refreshDefaultRange(rows) {
  state.parsedRows = rows;
  state.ytdRange = resolveYearToDate({ rows });
  if (state.preset === "ytd") {
    state.customFrom = state.ytdRange.start;
    state.customTo = state.ytdRange.end;
  }
}

function cardsFromRows(rows) {
  return [...new Set(rows.map((row) => String(row.card || "").trim()).filter(Boolean))].sort();
}

function selectedCardSet(cards) {
  return cardSetFromSelection(state.selectedCards, cards);
}

function syncSelectedCards(cards) {
  state.selectedCards = resolveSelectedCards(state.selectedCards, cards);
}

/**
 * Edge months are trimmed only for an unbounded "All time" view; any explicit
 * range keeps its own first and last month. This used to be a checkbox.
 */
function trimsEdgeMonths(filters) {
  return !filters.ranged;
}

function visibleSpendRows(rows, filters) {
  let matched = matchingSpendRows(rows, { cards: filters.cardSet, dateRange: filters.dateRange });
  if (trimsEdgeMonths(filters)) {
    matched = dropEdgeCats(
      matched.map((row) => ({
        ...row,
        month: String(row.transaction_date || "").slice(0, 7),
        date: row.transaction_date,
      })),
    );
  }
  return matched;
}

/** The one line under a page title: how many transactions, which cards, which dates. */
function transactionCaption(rows, filters) {
  const visible = visibleSpendRows(rows, filters);
  const selected = [...(filters.cardSet || [])];
  const noun = visible.length === 1 ? "transaction" : "transactions";
  const cardLabel = selected.length ? selected.join(", ") : "none";
  const count =
    visible.length === rows.length
      ? visible.length.toLocaleString("en-US")
      : `${visible.length.toLocaleString("en-US")} of ${rows.length.toLocaleString("en-US")}`;
  const range = rangeCaption(filters.dateRange);
  const parts = [`${count} ${noun}`, `cards: ${cardLabel}`];
  if (range && range !== "all time") parts.push(range);
  return parts.join(" · ");
}

/** Human wording for the applied range, matching what the charts actually use. */
function rangeCaption(range) {
  return rangeCaptionFor(range, { today: isoToday() });
}

function shiftMonths(day, months) {
  const monthIndex = day.getMonth() + months;
  const year = day.getFullYear() + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(day.getDate(), lastDay));
}

function latestTransactionDate(rows) {
  let latest = null;
  for (const row of rows) {
    const raw = String(row.transaction_date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) continue;
    if (!latest || raw > latest) latest = raw;
  }
  return latest;
}

function isNarrow(limit) {
  return window.innerWidth < limit;
}

function filtersAreActive(cards) {
  return computeFiltersAreActive({
    preset: state.preset,
    selectedCards: state.selectedCards,
    cards,
  });
}

function effectiveCardBarMode() {
  if (state.cardBarMode === "stack" || state.cardBarMode === "group") return state.cardBarMode;
  return isNarrow(MOBILE_CHART) ? "stack" : "group";
}

async function persist() {
  if (!shouldPersistStatements(state.sampleMode)) {
    await forgetMemory();
    return;
  }
  if (!state.files.length) {
    const forgotten = await forgetMemory();
    if (forgotten.status !== "forgotten") state.memoryError = FORGET_FAILED;
    else state.memoryError = "";
    return;
  }
  state.revision += 1;
  const result = await saveMemory({
    files: state.files,
    maps: state.maps,
    revision: state.revision,
  });
  if (result.status !== "saved") {
    state.memoryError = result.message === undefined ? BAD_SAVE : result.message || BAD_SAVE;
  } else {
    state.memoryError = "";
  }
}

async function rememberUploads(records) {
  const previous = state.files;
  const next = applyIncomingUploads({
    previousFiles: previous,
    previousMaps: state.maps,
    incoming: records,
    sampleMode: state.sampleMode,
  });
  const changed =
    next.replacedSamples ||
    next.files.length !== previous.length ||
    next.files.some((row, i) => row.name !== previous[i]?.name || row.data !== previous[i]?.data);
  state.files = next.files;
  state.maps = next.maps;
  state.sampleMode = next.sampleMode;
  state.uploadNotice = (next.skipped || []).map(
    (row) => `${row.name} was already loaded as ${row.existing}, so it wasn't stored twice.`,
  );
  if (changed) await persist();
  return changed;
}

async function loadBundledSamples() {
  const records = [];
  for (const path of SAMPLE_FILES) {
    const res = await fetch(path);
    if (!res.ok) continue;
    const name = path.split("/").pop();
    records.push({ name, data: new Uint8Array(await res.arrayBuffer()) });
  }
  state.bundledSamples = bundledSampleMap(records);
  return records;
}

function sampleBannerHtml() {
  if (!state.sampleMode) return "";
  return `<div class="info sample-banner">${escapeHtml(SAMPLE_BANNER)}</div>`;
}

function uploadNoticeHtml() {
  if (!state.uploadNotice?.length) return "";
  const items = state.uploadNotice.map((text) => `<li>${escapeHtml(text)}</li>`).join("");
  return `<div class="info upload-notice"><strong>Already loaded</strong><ul>${items}</ul></div>`;
}

async function clearSavedStatements() {
  const result = await forgetMemory();
  if (result.status !== "forgotten") state.memoryError = FORGET_FAILED;
  else state.memoryError = "";
  state.files = [];
  state.maps = {};
  state.importResult = null;
  state.sampleMode = false;
  state.showUpload = false;
  state.selectedCards = null;
  state.editFile = "";
}

async function removeOneStatement(name) {
  const next = removeStatementFile({ files: state.files, maps: state.maps, name });
  state.files = next.files;
  state.maps = next.maps;
  if (state.editFile === name) state.editFile = "";
  if (!state.files.length) {
    await clearSavedStatements();
    return;
  }
  if (state.sampleMode && !filesAreOnlyBundledSamples(state.files, state.bundledSamples)) {
    state.sampleMode = false;
  }
  await persist();
}

async function removeRedundantCopies() {
  parseRows();
  const redundant = new Set(
    (state.importResult?.reports || []).filter((r) => r.redundant).map((r) => r.name),
  );
  if (!redundant.size) return;
  let files = state.files;
  let maps = state.maps;
  for (const name of redundant) {
    const next = removeStatementFile({ files, maps, name });
    files = next.files;
    maps = next.maps;
  }
  state.files = files;
  state.maps = maps;
  if (!state.files.length) {
    await clearSavedStatements();
    return;
  }
  await persist();
}

async function saveAccountName(filename, card) {
  const report = (state.importResult?.reports || []).find((row) => row.name === filename);
  if (!report?.mapping) return;
  const mapping = fileMapping({
    ...report.mapping,
    card: String(card || "").trim() || "Card",
  });
  if (!mappingIsComplete(mapping)) return;
  state.maps[filename] = mapping;
  await persist();
  parseRows();
}

function renderTitle() {
  app.innerHTML = `
    <div class="title-page">
      <p class="eyebrow">Budget</p>
      <h1>Understanding<br>your spending.</h1>
      <p class="lede">Upload your card statement CSVs to see where your money goes. Nothing leaves your browser.</p>
      <div class="title-actions">
        <button class="primary" id="get-started">Get started</button>
        <button class="secondary" id="try-sample-landing" type="button">Try it with sample data</button>
      </div>
    </div>`;
  document.getElementById("get-started").onclick = () => {
    state.showUpload = true;
    render();
  };
  document.getElementById("try-sample-landing").onclick = async () => {
    await startSamples();
    const rows = parseRows();
    state.page = rows.length ? "Category" : "Statements";
    render();
  };
}

async function startSamples() {
  const records = await loadBundledSamples();
  if (records.length !== SAMPLE_FILES.length) {
    throw new Error("Could not load the sample statements");
  }
  state.files = records.map((row) => ({ name: row.name, data: row.data }));
  state.maps = {};
  state.sampleMode = true;
}

function uploadControls(id) {
  const showSample = !state.files.length || state.sampleMode;
  return `
    <div class="drop" data-drop="${id}">
      <input id="${id}" type="file" accept=".csv,text/csv" multiple>
      <label class="drop-label" for="${id}">
        <strong>Drop CSV statements here</strong>
        <span>or click to choose files</span>
      </label>
    </div>
    ${
      showSample
        ? `<div class="file-actions">
      <button class="secondary" id="try-sample" type="button">Try sample statements</button>
    </div>`
        : ""
    }`;
}

function bindDropzone(id, after) {
  const zone = document.querySelector(`[data-drop="${id}"]`);
  const input = document.getElementById(id);
  if (!zone || !input) return;
  const take = async (fileList) => {
    if (!fileList?.length) return;
    const records = await filesFromList(fileList);
    await rememberUploads(records);
    await after();
  };
  input.onchange = async () => {
    await take(input.files);
  };
  ["dragenter", "dragover"].forEach((evt) => {
    zone.addEventListener(evt, (e) => {
      e.preventDefault();
      zone.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    zone.addEventListener(evt, (e) => {
      e.preventDefault();
      zone.classList.remove("dragover");
    });
  });
  zone.addEventListener("drop", async (e) => {
    await take(e.dataTransfer?.files);
  });
  zone.addEventListener("click", (e) => {
    if (e.target === input || e.target.closest("label")) return;
    input.click();
  });
}

function bindUpload(id, after) {
  bindDropzone(id, after);
  const sample = document.getElementById("try-sample");
  if (sample) {
    sample.onclick = async () => {
      await startSamples();
      await after();
    };
  }
}

function renderUpload() {
  app.innerHTML = `
    <div class="upload-page">
      <p class="eyebrow">Budget</p>
      <h1>Upload any of your statements.</h1>
      ${uploadControls("statement-upload")}
      <p class="lede">A credit or debit card CSV is enough. Several files are fine; columns are guessed.</p>
      <p class="caption privacy-note">Your statements stay in this browser and are never uploaded. Anyone who uses this browser can open them, and they come back next time until you clear them from Statements.</p>
      ${state.memoryError ? `<p class="caption">${escapeHtml(state.memoryError)}</p>` : ""}
    </div>`;
  bindUpload("statement-upload", async () => {
    const rows = parseRows();
    state.page = rows.length ? "Category" : "Statements";
    render();
  });
}

function mappingEditorHtml(name, headers, mapping) {
  const cols = mapping.columns || {};
  const options = (current) =>
    [`<option value="">${NONE_LABEL}</option>`]
      .concat(
        headers.map(
          (h) =>
            `<option value="${escapeHtml(h)}" ${h === current ? "selected" : ""}>${escapeHtml(h)}</option>`,
        ),
      )
      .join("");
  const pick = (label, key) =>
    `<label class="field">${escapeHtml(label)}<select data-col="${key}">${options(cols[key])}</select></label>`;
  return `
    <div class="map-editor" data-file="${escapeHtml(name)}">
      <div class="checks">
        <label class="check-row"><input type="radio" name="mode-${escapeHtml(name)}" value="single" ${mapping.amount_mode === "single" ? "checked" : ""}> Single amount column</label>
        <label class="check-row"><input type="radio" name="mode-${escapeHtml(name)}" value="debit_credit" ${mapping.amount_mode === "debit_credit" ? "checked" : ""}> Debit + Credit columns</label>
      </div>
      <div class="map-grid">
        <div>
          ${pick("Transaction date *", "transaction_date")}
          ${pick("Posted date", "posted_date")}
          ${pick("Description / merchant *", "description")}
          ${pick("Category", "category")}
        </div>
        <div>
          ${mapping.amount_mode === "single" ? pick("Amount *", "amount") : `${pick("Debit", "debit")}${pick("Credit", "credit")}`}
          ${pick("Card last 4", "card_last4")}
        </div>
      </div>
      <label class="field">Card name<input data-card value="${escapeHtml(mapping.card || accountNameForFile(name, headers) || "Card")}"></label>
      <div class="checks">
        <label class="check-row"><input type="checkbox" data-spend ${mapping.spend_only ? "checked" : ""}> Spend only (drop amount ≤ 0)</label>
        <label class="check-row"><input type="checkbox" data-invert ${mapping.invert_amount ? "checked" : ""}> Invert amount sign (purchases are negative in the file)</label>
      </div>
      <button class="primary" data-apply type="button">Use this file</button>
    </div>`;
}

function readEditor(root) {
  const name = root.dataset.file;
  const mode = root.querySelector(`input[name="mode-${CSS.escape(name)}"]:checked`)?.value || "single";
  const columns = Object.fromEntries(TARGET_FIELDS.map((k) => [k, null]));
  root.querySelectorAll("select[data-col]").forEach((el) => {
    columns[el.dataset.col] = el.value || null;
  });
  if (mode === "single") {
    columns.debit = null;
    columns.credit = null;
  } else {
    columns.amount = null;
  }
  return fileMapping({
    card: root.querySelector("[data-card]").value.trim() || "Card",
    amount_mode: mode,
    columns,
    spend_only: root.querySelector("[data-spend]").checked,
    invert_amount: root.querySelector("[data-invert]").checked,
  });
}

function bindEditors() {
  document.querySelectorAll(".map-editor").forEach((root) => {
    root.querySelectorAll('input[type="radio"]').forEach((el) => {
      el.onchange = () => {
        const mapping = readEditor(root);
        mapping.amount_mode = el.value;
        const report = state.importResult.reports.find((r) => r.name === root.dataset.file);
        root.outerHTML = mappingEditorHtml(root.dataset.file, report.headers, mapping);
        bindEditors();
      };
    });
    const apply = root.querySelector("[data-apply]");
    apply.onclick = async () => {
      const mapping = readEditor(root);
      if (!mappingIsComplete(mapping)) return;
      state.maps[root.dataset.file] = mapping;
      await persist();
      parseRows();
      render();
    };
  });
}

function cardRenameHtml(report, { labelled = true } = {}) {
  const card = (report.accounts || [])[0] || report.mapping?.card || "Card";
  return `
    <div class="account-rename" data-rename-file="${escapeHtml(report.name)}">
      <label class="field">${labelled ? "Card name" : `<span class="sr-only">Card name</span>`}
        <input data-account-name type="text" value="${escapeHtml(card)}" maxlength="40" aria-label="Card name">
      </label>
      <button class="secondary compact" data-save-account type="button">Save</button>
    </div>`;
}

function duplicateNoteHtml(report) {
  if (!report?.duplicate_rows) return "";
  const target = report.duplicate_of ? ` already in ${report.duplicate_of}` : " already loaded";
  const label = report.redundant
    ? `${Number(report.duplicate_rows).toLocaleString("en-US")} rows${target} · redundant copy`
    : `${Number(report.duplicate_rows).toLocaleString("en-US")} rows${target}`;
  return `<span class="dup-note">${escapeHtml(label)}</span>`;
}

/** Per-file column mapping, folded away until someone needs to fix a guess. */
function fileAdvancedHtml(report) {
  const open = state.editFile === report.name;
  return `
    <details class="file-advanced" ${open ? "open" : ""}>
      <summary>Advanced</summary>
      <p class="caption">Columns were guessed from the file. Change one if this file looks wrong.</p>
      <div class="pills">${String(report.columns_used || "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => `<span class="pill">${escapeHtml(part)}</span>`)
        .join("")}</div>
      <button class="secondary compact" data-fix-columns="${escapeHtml(report.name)}" type="button">Fix columns</button>
    </details>`;
}

function statementsReadHtml(recognized) {
  const anyOverlap = recognized.some((r) => r.duplicate_rows);
  const table = `
    <div class="table-wrap statement-table">
      <table>
        <thead><tr><th>File</th><th>Card</th><th class="num">New rows</th>${anyOverlap ? "<th>Overlap</th>" : ""}<th></th></tr></thead>
        <tbody>
          ${recognized
            .map(
              (r) => `<tr>
                <td>${escapeHtml(r.name)}</td>
                <td>${cardRenameHtml(r, { labelled: false })}</td>
                <td class="num">${Number(r.rows_kept).toLocaleString("en-US")}</td>
                ${anyOverlap ? `<td>${duplicateNoteHtml(r) || `<span class="caption">—</span>`}</td>` : ""}
                <td>
                  ${fileAdvancedHtml(r)}
                  <button class="ghost compact" data-remove-file="${escapeHtml(r.name)}" type="button">${r.redundant ? "Remove copy" : "Remove"}</button>
                </td>
              </tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
  const cards = `
    <div class="statement-cards">
      ${recognized
        .map(
          (r) => `<article class="statement-card">
            <header>
              <div class="filename">${escapeHtml(r.name)}</div>
              <span class="rows">${Number(r.rows_kept).toLocaleString("en-US")} new rows</span>
            </header>
            ${duplicateNoteHtml(r)}
            ${cardRenameHtml(r)}
            ${fileAdvancedHtml(r)}
            <div class="file-actions">
              <button class="ghost compact" data-remove-file="${escapeHtml(r.name)}" type="button">${r.redundant ? "Remove copy" : "Remove"}</button>
            </div>
          </article>`,
        )
        .join("")}
    </div>`;
  return table + cards;
}

function renderStatements() {
  parseRows();
  const result = state.importResult;
  const files = state.files;
  const recognizedReports = (result?.reports || []).filter((r) => r.status === "recognized");
  const redundant = recognizedReports.filter((r) => r.redundant);
  let body = `
    <h1>Statements</h1>
    ${sampleBannerHtml()}
    ${uploadNoticeHtml()}
    ${uploadControls("add-statements")}
    <div class="file-actions">
      ${files.length ? `<button class="danger" id="forget" type="button">Clear saved data</button>` : ""}
      ${
        redundant.length
          ? `<button class="secondary" id="remove-redundant" type="button">Remove ${redundant.length} redundant cop${redundant.length === 1 ? "y" : "ies"}</button>`
          : ""
      }
    </div>
    ${state.memoryError ? `<p class="caption">${escapeHtml(state.memoryError)}</p>` : ""}
  `;
  if (!files.length) {
    body += `<div class="info">No files yet. Select the CSVs from your statements folder to see the charts.</div>`;
  } else if (result) {
    const stats = result.stats;
    body += `<h2>Files loaded</h2>
      <p><strong>${stats.final.toLocaleString("en-US")}</strong> transactions from <strong>${stats.recognized}</strong> file${stats.recognized === 1 ? "" : "s"}
      ${stats.duplicates_removed ? ` · ${stats.duplicates_removed.toLocaleString("en-US")} overlapping rows counted once` : ""}</p>`;
    if (redundant.length) {
      body += `<div class="info"><strong>${redundant.length} file${redundant.length === 1 ? " holds" : "s hold"} no new transactions.</strong>
        They duplicate another saved file, so their rows are counted once. Remove ${redundant.length === 1 ? "it" : "them"} to keep the list tidy.</div>`;
    }
    const recognized = result.reports.filter((r) => r.status === "recognized");
    if (recognized.length) {
      body += statementsReadHtml(recognized);
      if (state.editFile) {
        const chosen = recognized.find((r) => r.name === state.editFile);
        if (chosen) body += mappingEditorHtml(chosen.name, chosen.headers, chosen.mapping);
      }
    }
    const empty = result.reports.filter((r) => r.status === "empty");
    if (empty.length) {
      body += `<p class="caption">Skipped empty files: ${escapeHtml(empty.map((r) => r.name).join(", "))}</p>`;
      body += empty
        .map(
          (report) =>
            `<button class="ghost compact" data-remove-file="${escapeHtml(report.name)}" type="button">Remove ${escapeHtml(report.name)}</button>`,
        )
        .join("");
    }
    const skipped = result.reports.filter((r) => r.status === "unrecognized" || r.status === "error");
    if (skipped.length) {
      body += `<h2>Couldn't read</h2>`;
      for (const report of skipped) {
        if (report.status === "error") {
          body += `<div class="error">${escapeHtml(report.name)}: ${escapeHtml(report.message)}</div>
            <button class="ghost compact" data-remove-file="${escapeHtml(report.name)}" type="button">Remove</button>`;
        } else {
          body += `<details open><summary>${escapeHtml(report.name)}</summary>
            <p class="caption">${escapeHtml(report.message)}</p>
            <p class="caption">Columns: ${escapeHtml((report.headers || []).join(" · "))}</p>
            ${mappingEditorHtml(report.name, report.headers, report.mapping || fileMapping())}
            <button class="ghost compact" data-remove-file="${escapeHtml(report.name)}" type="button">Remove</button>
          </details>`;
        }
      }
    }
  }
  return body;
}

function navButtons() {
  return PAGES.map(
    (page) =>
      `<button type="button" data-page="${page}" aria-current="${state.page === page ? "page" : "false"}">${page}</button>`,
  ).join("");
}

function filtersHtml(rows, idPrefix, filters) {
  const cards = cardsFromRows(rows);
  syncSelectedCards(cards);
  const range = currentRange();
  const visible = filters ? visibleSpendRows(rows, filters) : [];
  const fallbackNote = ytdFallbackNote(state.preset === "ytd" ? range : null);
  return `
    ${idPrefix ? "" : "<h3>Chart filters</h3>"}
    <p class="caption filters-summary">${visible.length.toLocaleString("en-US")} matching transaction${visible.length === 1 ? "" : "s"}</p>
    <label class="field">Date range
      <select id="${idPrefix}preset">${Object.entries(PRESET_LABELS)
        .map(([k, v]) => `<option value="${k}" ${state.preset === k ? "selected" : ""}>${v}</option>`)
        .join("")}</select>
    </label>
    ${
      state.preset === "custom"
        ? `<label class="field">From<input id="${idPrefix}custom-from" type="date" value="${state.customFrom}"></label>
           <label class="field">To<input id="${idPrefix}custom-to" type="date" value="${state.customTo}"></label>`
        : ""
    }
    ${fallbackNote ? `<p class="caption">${escapeHtml(fallbackNote)}</p>` : ""}
    <h3>Cards</h3>
    <div class="cards">
      ${cards
        .map(
          (card) =>
            `<label><input type="checkbox" data-card="${escapeHtml(card)}" ${state.selectedCards.includes(card) ? "checked" : ""}> ${escapeHtml(card)}</label>`,
        )
        .join("")}
    </div>`;
}

function sidebarHtml() {
  return `
    <aside class="sidebar">
      <button class="brand" id="brand-home" type="button">Budget</button>
      <nav class="nav">${navButtons()}</nav>
    </aside>`;
}

function filtersButtonHtml(active, { id = "", className = "" } = {}) {
  return `<button class="ghost compact filters-toggle${className ? ` ${className}` : ""}"${id ? ` id="${id}"` : ""} data-filters-toggle type="button" aria-expanded="${state.filtersOpen ? "true" : "false"}" aria-controls="filters-panel">Filters${active ? `<span class="dot" aria-label="Filters changed"></span>` : ""}</button>`;
}

function topbarHtml(rows, filters) {
  const cards = cardsFromRows(rows);
  const showFilters = state.page !== "Statements";
  const active = showFilters && filtersAreActive(cards);
  return `
    <header class="topbar">
      <div class="topbar-row">
        <button class="brand" id="brand-home" type="button">Budget</button>
        ${showFilters ? filtersButtonHtml(active, { id: "filters-toggle" }) : ""}
      </div>
      <nav class="nav">${navButtons()}</nav>
    </header>
    ${
      showFilters
        ? `<div class="filters-backdrop ${state.filtersOpen ? "open" : ""}" id="filters-backdrop"></div>
           <div class="filters-panel ${state.filtersOpen ? "open" : ""}" id="filters-panel" role="dialog" aria-label="Chart filters">
             <div class="filters-panel-head">
               <strong>Chart filters</strong>
               <button class="ghost compact" id="filters-close" type="button">Done</button>
             </div>
             <div class="filters-panel-body">
               ${filtersHtml(rows, "m-", filters)}
             </div>
           </div>`
        : ""
    }`;
}

function bindFilterControls(prefix) {
  const preset = document.getElementById(`${prefix}preset`);
  if (preset) {
    preset.onchange = () => {
      state.preset = preset.value;
      resetDrillState(state);
      render();
    };
  }
  const from = document.getElementById(`${prefix}custom-from`);
  const to = document.getElementById(`${prefix}custom-to`);
  if (from) from.onchange = () => { state.customFrom = from.value; resetDrillState(state); render(); };
  if (to) to.onchange = () => { state.customTo = to.value; resetDrillState(state); render(); };
}

function bindSidebar(rows) {
  document.querySelectorAll("[data-page]").forEach((btn) => {
    btn.onclick = () => {
      state.page = btn.dataset.page;
      state.filtersOpen = false;
      resetDrillState(state);
      render();
      window.scrollTo(0, 0);
    };
  });
  document.querySelectorAll("#brand-home").forEach((btn) => {
    btn.onclick = () => {
      state.page = "Category";
      state.filtersOpen = false;
      resetDrillState(state);
      render();
      window.scrollTo(0, 0);
    };
  });
  bindFilterControls("");
  bindFilterControls("m-");
  document.querySelectorAll('input[type="checkbox"][data-card]').forEach((el) => {
    el.onchange = () => {
      const boxes = [...document.querySelectorAll(`input[type="checkbox"][data-card="${CSS.escape(el.dataset.card)}"]`)];
      boxes.forEach((box) => {
        box.checked = el.checked;
      });
      const scope = el.closest(".filters-panel") || el.closest(".sidebar") || document;
      state.selectedCards = [...scope.querySelectorAll('input[type="checkbox"][data-card]:checked')].map((n) => n.dataset.card);
      resetDrillState(state);
      render();
    };
  });
  const closeFilters = () => {
    state.filtersOpen = false;
    render();
  };
  document.querySelectorAll("[data-filters-toggle]").forEach((btn) => {
    btn.onclick = () => {
      state.filtersOpen = !state.filtersOpen;
      render();
    };
  });
  const backdrop = document.getElementById("filters-backdrop");
  if (backdrop) backdrop.onclick = closeFilters;
  const closeBtn = document.getElementById("filters-close");
  if (closeBtn) closeBtn.onclick = closeFilters;
}

function metricsHtml(items) {
  return `<div class="metrics">${items
    .map((item) => `<div class="metric"><div class="label">${escapeHtml(item.label)}</div><div class="value">${escapeHtml(item.value)}</div></div>`)
    .join("")}</div>`;
}

function titleCaseHeader(key) {
  const labels = {
    category: "Category",
    total: "Total",
    on_chart: "On chart",
    avg_per_month: "Avg / month",
    period_total: "Period total",
    card: "Card",
    file: "File",
    rows: "Rows",
  };
  return labels[key] || key.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function tableHtml(rows, columns) {
  if (!rows.length) return `<p class="caption">None.</p>`;
  const moneyKeys = new Set(["total", "avg_per_month", "period_total"]);
  const numericKeys = new Set([...moneyKeys, "count"]);
  return `<div class="table-wrap"><table><thead><tr>${columns
    .map((c) => `<th class="${numericKeys.has(c) ? "num" : ""}">${escapeHtml(titleCaseHeader(c))}</th>`)
    .join("")}</tr></thead><tbody>
    ${rows
      .map(
        (row) => `<tr>${columns
          .map((c) => {
            if (moneyKeys.has(c)) {
              return `<td class="num">${escapeHtml(moneyExact(Number(row[c])))}</td>`;
            }
            if (c === "count") {
              return `<td class="num">${escapeHtml(Number(row[c]).toLocaleString("en-US"))}</td>`;
            }
            return `<td>${escapeHtml(row[c])}</td>`;
          })
          .join("")}</tr>`,
      )
      .join("")}
  </tbody></table></div>`;
}

function categoryModeSelect(id, mode) {
  return `<label class="field grow">Categories
    <select id="${id}">${CATEGORY_MODES.map(
      ([value, label]) => `<option value="${value}" ${mode === value ? "selected" : ""}>${label}</option>`,
    ).join("")}</select>
  </label>`;
}

/** "Show N series" slider, folded into the advanced disclosure. */
function seriesSliderHtml(id, value, max) {
  return `<label class="field">Series on chart
    <input id="${id}" type="range" min="1" max="${max}" value="${Math.min(value, max)}">
    <span id="${id}-val">${Math.min(value, max)}</span>
  </label>`;
}

function advancedDisclosure(inner) {
  const open = state.showAdvanced;
  return `<details class="advanced" ${open ? "open" : ""}>
    <summary>Chart options</summary>
    ${inner}
  </details>`;
}

let lastCharts = null;

function mountCharts(charts) {
  lastCharts = charts;
  const host = document.getElementById("charts-root");
  if (!host || !charts) return;
  if (state.expandedCategory && charts.model?.plotCats && !charts.model.plotCats.includes(state.expandedCategory)) {
    state.expandedCategory = null;
  }
  const ctx = { ...charts, state, rerender: render };
  if (charts.kind === "category") mountCategoryCharts(host, ctx);
  else if (charts.kind === "averages") mountAveragesCharts(host, ctx);
  else if (charts.kind === "card") mountCardCharts(host, ctx);
}

let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (lastCharts && document.getElementById("charts-root")) {
      if (state.page === "Cards" && state.cardBarMode === "auto") render();
      else mountCharts(lastCharts);
    }
  }, 120);
});

function noCardsSelected(filters) {
  return Boolean(filters.cardSet && filters.cardSet.size === 0);
}

/** Rows (category, total, card…) largest first — used by every summary table. */
function sortRowsDescending(rows, key) {
  return [...rows].sort((a, b) => (Number(b[key]) || 0) - (Number(a[key]) || 0));
}

/** One transaction list shared by the analyzer drill-downs. */
function analyzerTxList(rows, heading, listId, extra = {}) {
  return transactionListHtml({
    rows,
    sort: state.txSort,
    shown: state.txShown,
    showCategory: extra.showCategory ?? true,
    heading,
    listId,
    actionsHtml: extra.actionsHtml || "",
  });
}

/**
 * The Spend analyzer block: month selector → selected-month summary → Breakdown.
 * Tapping the summary or a breakdown row expands the matching transactions.
 */
function analyzerSection(loaded, filters, foldInto = null) {
  const model = buildSpendAnalyzerModel({
    rows: loaded,
    month: state.analyzerMonth,
    tab: state.analyzerTab,
    year: state.analyzerYear,
    all: state.analyzerAll,
    today: isoToday(),
    foldInto,
  });
  if (!model.selected) {
    return { html: `<div class="warn">No transactions match these filters.</div>`, bind() {} };
  }
  state.analyzerMonth = model.selected;
  state.analyzerYear = model.year;
  if (state.analyzerRow && !model.breakdown.some((row) => row.name === state.analyzerRow)) {
    state.analyzerRow = null;
  }

  const monthOpen = state.analyzerMonthOpen;
  const monthTxHtml = monthOpen
    ? analyzerTxList(
        analyzerTxRows({ model, rows: loaded }),
        "",
        "sa-month-tx-list",
        { showCategory: true },
      )
    : "";

  const rowOpen = state.analyzerRow;
  let rowTxHtml = "";
  if (rowOpen) {
    const rowTx = analyzerTxRows({ model, rows: loaded, tab: model.tab, name: rowOpen });
    rowTxHtml = analyzerTxList(rowTx, `${rowOpen} · ${model.monthName}`, "sa-row-tx-list", {
      showCategory: model.tab === "merchant",
    });
  }

  const html = spendAnalyzerHtml({
    model,
    subtitle: `Spending by ${model.tab}`,
    monthOpen,
    monthTxHtml,
    rowName: rowOpen,
    rowTxHtml,
  });

  const resetTx = () => {
    state.txShown = TX_PAGE_SIZE;
    state.txSort = "date";
  };

  return {
    html,
    bind() {
      const root = document.querySelector(".spend-analyzer");
      bindSpendAnalyzer(root, {
        onMonth(month) {
          if (state.analyzerMonth === month) return;
          state.analyzerMonth = month;
          state.analyzerRow = null;
          state.analyzerMonthOpen = false;
          resetTx();
          render();
        },
        onMonthTotal() {
          state.analyzerMonthOpen = !state.analyzerMonthOpen;
          if (state.analyzerMonthOpen) state.analyzerRow = null;
          resetTx();
          render();
        },
        onTab(tab) {
          state.analyzerTab = tab;
          state.analyzerRow = null;
          resetTx();
          render();
        },
        onRow(name) {
          state.analyzerRow = state.analyzerRow === name ? null : name;
          if (state.analyzerRow) state.analyzerMonthOpen = false;
          resetTx();
          render();
        },
        onAll() {
          state.analyzerAll = !state.analyzerAll;
          render();
        },
        onYear() {
          // Step back through the years that have data, wrapping to the newest.
          const older = model.years.filter((year) => year < model.year);
          const next = older.length ? older[older.length - 1] : model.years[model.years.length - 1];
          if (next == null || next === model.year) return;
          state.analyzerYear = next;
          state.analyzerMonth = null;
          state.analyzerRow = null;
          state.analyzerMonthOpen = false;
          resetTx();
          render();
        },
      });
      bindTxSortControls(root, resetTx);
    },
  };
}

/** Sort/paging controls inside a transaction panel. */
function bindTxSortControls(root, resetTx) {
  if (!root) return;
  root.querySelectorAll("[data-tx-sort]").forEach((btn) => {
    btn.onclick = () => {
      state.txSort = btn.dataset.txSort;
      state.txShown = TX_PAGE_SIZE;
      render();
    };
  });
  const more = root.querySelector("[data-tx-more]");
  if (more) {
    more.onclick = () => {
      state.txShown = (state.txShown || TX_PAGE_SIZE) + TX_PAGE_SIZE;
      render();
    };
  }
  void resetTx;
}

function categoryPage(rows, filters) {
  if (noCardsSelected(filters)) return { html: `<div class="warn">No transactions match these filters.</div>` };
  const mode = state.catMode;
  const useRaw = mode === "raw";
  const useRules = mode === "merchant";
  const normalize = !useRaw;
  let loaded;
  try {
    loaded = loadTransactions({
      rows,
      cards: filters.cardSet,
      normalize,
      useMerchantRules: useRules,
      dateRange: filters.dateRange,
      dropVenmoPaybacks: false,
    });
    if (trimsEdgeMonths(filters)) loaded = dropEdgeCats(loaded);
  } catch (err) {
    return { html: `<div class="warn">${escapeHtml(err.message)}</div>` };
  }
  if (!loaded.length) return { html: `<div class="warn">No transactions match these filters.</div>` };
  const always = normalize ? CORE_CATEGORIES : [];
  const [categories, totals, months, monthly] = aggregate(loaded, { always });
  const nCats = Math.max(categories.length, 1);
  if (state.catTopN > nCats) state.catTopN = nCats;
  const [named, remainder, otherDetail] = categoriesRolledIntoOther(categories, totals, state.catTopN, always);
  const otherTotal = otherDetail.reduce((sum, r) => sum + Number(r.total), 0);
  const model = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: state.catTopN,
    always,
  });
  const analyzer = analyzerSection(loaded, filters, remainder);

  const html = `
    ${analyzer.html}
    <div id="charts-root" class="charts-root"></div>
    ${advancedDisclosure(`
      ${categoryModeSelect("cat-mode", mode)}
      ${seriesSliderHtml("cat-topn", state.catTopN, nCats)}
      ${metricsHtml([
        { label: "Total spend", value: money(model.grand) },
        { label: "In Other", value: `${remainder.length} · ${money(otherTotal)}` },
      ])}
      <details>
        <summary>Categories in Other (${remainder.length})</summary>
        ${tableHtml(otherDetail.map((r) => ({ category: r.category, total: Number(r.total).toFixed(2) })), ["category", "total"])}
      </details>
    `)}`;
  return { html, charts: { kind: "category", model, rows: loaded }, bind() {
    document.getElementById("cat-mode").onchange = (e) => { state.catMode = e.target.value; resetDrillState(state); render(); };
    const topn = document.getElementById("cat-topn");
    if (topn) {
      topn.oninput = (e) => {
        state.catTopN = Number(e.target.value);
        document.getElementById("cat-topn-val").textContent = state.catTopN;
      };
      topn.onchange = () => { resetDrillState(state); render(); };
    }
    analyzer.bind();
  } };
}

function averagesPage(rows, filters) {
  if (noCardsSelected(filters)) return { html: `<div class="warn">No transactions match these filters.</div>` };
  const mode = state.avgMode;
  const useRaw = mode === "raw";
  const useRules = mode === "merchant";
  const normalize = !useRaw;
  let loaded;
  try {
    loaded = loadTransactions({
      rows,
      cards: filters.cardSet,
      normalize,
      useMerchantRules: useRules,
      dateRange: filters.dateRange,
      dropVenmoPaybacks: false,
    });
    if (trimsEdgeMonths(filters)) loaded = dropEdgeCats(loaded);
  } catch (err) {
    return { html: `<div class="warn">${escapeHtml(err.message)}</div>` };
  }
  if (!loaded.length) return { html: `<div class="warn">No transactions match these filters.</div>` };
  const always = normalize ? CORE_CATEGORIES : [];
  const [categories, totals, months, monthly] = aggregate(loaded, { always });
  const nMonths = months.length;
  const averages = Object.fromEntries(categories.map((c) => [c, (totals[c] || 0) / nMonths]));
  const nCats = Math.max(categories.length, 1);
  if (state.avgTopN > nCats) state.avgTopN = nCats;
  const [named, remainder, otherDetail] = categoriesRolledIntoOther(categories, averages, state.avgTopN, always);
  const otherDetailTotals = otherDetail.map((r) => ({
    category: r.category,
    avg_per_month: Number(r.total).toFixed(2),
    period_total: (totals[r.category] || 0).toFixed(2),
  }));
  const otherTotal = otherDetailTotals.reduce((sum, r) => sum + Number(r.period_total), 0);
  const model = buildAveragesChartModel(categories, totals, months, monthly, {
    topN: state.avgTopN,
    always,
    today: isoToday(),
  });
  const html = `
    <div id="charts-root" class="charts-root"></div>
    ${advancedDisclosure(`
      ${categoryModeSelect("avg-mode", mode)}
      ${seriesSliderHtml("avg-topn", state.avgTopN, nCats)}
      ${metricsHtml([
        { label: "Total spend", value: money(model.grand) },
        { label: "In Other", value: `${remainder.length} · ${money(otherTotal)}` },
      ])}
      <details>
        <summary>Categories in Other (${remainder.length})</summary>
        ${tableHtml(otherDetailTotals, ["category", "avg_per_month", "period_total"])}
      </details>
    `)}`;
  return { html, charts: { kind: "averages", model, rows: loaded }, bind() {
    document.getElementById("avg-mode").onchange = (e) => { state.avgMode = e.target.value; resetDrillState(state); render(); };
    const topn = document.getElementById("avg-topn");
    if (topn) {
      topn.oninput = (e) => {
        state.avgTopN = Number(e.target.value);
        document.getElementById("avg-topn-val").textContent = state.avgTopN;
      };
      topn.onchange = () => { resetDrillState(state); render(); };
    }
  } };
}

function cardPage(rows, filters) {
  if (noCardsSelected(filters)) return { html: `<div class="warn">No transactions match these filters.</div>` };
  try {
    let [months, cardNames, data] = loadMonthlyByCard({
      rows,
      cards: filters.cardSet,
      dateRange: filters.dateRange,
      dropVenmoPaybacks: false,
    });
    if (trimsEdgeMonths(filters)) {
      [months, data] = dropEdgeCards(months, data, { rows, cards: filters.cardSet });
    }
    if (!months.length) return { html: `<div class="warn">No months left to plot after filtering.</div>` };
    let win = Number(state.maWindow) || 3;
    let note = "";
    if (win > months.length) {
      win = Math.max(1, months.length);
      note = `<p class="caption">Trend line smoothed over ${win} month${win === 1 ? "" : "s"} (only ${months.length} shown).</p>`;
    }
    const barmode = effectiveCardBarMode();
    const model = buildCardChartModel(months, cardNames, data, { window: win, barmode });
    const cardRows = keepMonths(
      cardSpendTransactions(rows, { cards: filters.cardSet, dateRange: filters.dateRange }),
      months,
    );
    const html = `
      <div id="charts-root" class="charts-root"></div>
      ${note}
      ${advancedDisclosure(`
        <label class="field">Trend line smoothing (months)<input id="ma-window" type="number" min="1" value="${state.maWindow}"></label>
        <div class="field">Bars
          <div class="seg" role="group" aria-label="Bar mode">
            <button type="button" data-barmode="stack" aria-pressed="${barmode === "stack" ? "true" : "false"}">Stacked</button>
            <button type="button" data-barmode="group" aria-pressed="${barmode === "group" ? "true" : "false"}">Side by side</button>
          </div>
        </div>
        <details>
          <summary>Per-card totals</summary>
          ${tableHtml(
            sortRowsDescending(
              cardNames.map((card) => ({
                card,
                total: months.reduce((sum, m) => sum + (data[m]?.[card] || 0), 0),
              })),
              "total",
            ).map(({ card, total: cardTotal }) => ({ card, total: cardTotal.toFixed(2) })),
            ["card", "total"],
          )}
        </details>
      `)}`;
    return { html, charts: { kind: "card", model, rows: cardRows }, bind() {
      const ma = document.getElementById("ma-window");
      if (ma) ma.onchange = (e) => { state.maWindow = Number(e.target.value) || 3; resetDrillState(state); render(); };
      document.querySelectorAll("[data-barmode]").forEach((btn) => {
        btn.onclick = () => {
          state.cardBarMode = btn.dataset.barmode;
          render();
        };
      });
    } };
  } catch (err) {
    return { html: `<div class="error">${escapeHtml(err.message)}</div>` };
  }
}

function renderApp() {
  const rows = parseRows();
  if (!rows.length && state.page !== "Statements") state.page = "Statements";
  refreshDefaultRange(rows);
  const cards = cardsFromRows(rows);
  syncSelectedCards(cards);
  const dateRange = currentRange();
  const filters = {
    rows,
    cardSet: selectedCardSet(cards),
    dateRange,
    ranged: dateRange.start != null || dateRange.end != null,
  };

  let main = "";
  let page = null;
  if (state.page === "Statements") {
    main = renderStatements();
  } else {
    const latest = latestTransactionDate(rows);
    const cutoff = shiftMonths(new Date(), -2);
    const cutoffIso = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
    const stale = latest && latest < cutoffIso;
    const unread = (state.importResult?.reports || []).filter((r) => r.status === "unrecognized" || r.status === "error");
    main = `
      ${sampleBannerHtml()}
      ${unread.length ? `<div class="warn">Couldn’t read ${escapeHtml(unread.map((r) => r.name).join(", "))}.</div>
        <button class="ghost" id="fix-files" type="button">Fix those files</button>` : ""}
      ${stale ? `<p class="as-of-stale">More than two months old. Upload a newer statement if you have one.</p>` : ""}
      <div class="page-head">
        <div>
          <h1>${state.page}</h1>
          <p class="caption filter-caption">${escapeHtml(transactionCaption(rows, filters))}</p>
        </div>
        <div class="head-actions">
          ${filtersButtonHtml(filtersAreActive(cardsFromRows(rows)), { className: "page-filters-btn" })}
          <button class="secondary compact" id="add-statements-btn" type="button" aria-expanded="${state.addOpen ? "true" : "false"}"><span class="label-full">Add statements</span><span class="label-short">Add</span></button>
        </div>
      </div>
      <div class="add-drawer ${state.addOpen ? "" : "hidden"}" id="add-drawer">
        ${uploadControls("add-more")}
      </div>
    `;
    if (state.page === "Cards") page = cardPage(rows, filters);
    else if (state.page === "Category") page = categoryPage(rows, filters);
    else page = averagesPage(rows, filters);
    main += page.html;
  }

  app.innerHTML = `<div class="layout">${topbarHtml(rows, filters)}${sidebarHtml()}<main class="main">${main}</main></div>`;
  bindSidebar(rows);
  if (state.page === "Statements") {
    bindUpload("add-statements", async () => render());
    const forget = document.getElementById("forget");
    if (forget) {
      forget.onclick = async () => {
        const ok = window.confirm(
          "Clear the statements saved in this browser? The charts go back to the start, and this cannot be undone.",
        );
        if (!ok) return;
        await clearSavedStatements();
        render();
      };
    }
    const removeRedundant = document.getElementById("remove-redundant");
    if (removeRedundant) {
      removeRedundant.onclick = async () => {
        await removeRedundantCopies();
        render();
      };
    }
    document.querySelectorAll("[data-remove-file]").forEach((btn) => {
      btn.onclick = async () => {
        await removeOneStatement(btn.dataset.removeFile);
        render();
      };
    });
    document.querySelectorAll("[data-fix-columns]").forEach((btn) => {
      btn.onclick = () => {
        state.editFile = state.editFile === btn.dataset.fixColumns ? "" : btn.dataset.fixColumns;
        render();
      };
    });
    document.querySelectorAll("[data-rename-file]").forEach((root) => {
      const save = root.querySelector("[data-save-account]");
      const input = root.querySelector("[data-account-name]");
      if (!save || !input) return;
      const apply = async () => {
        await saveAccountName(root.dataset.renameFile, input.value);
        render();
      };
      save.onclick = apply;
      input.onkeydown = (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          apply();
        }
      };
    });
    bindEditors();
  } else {
    const addBtn = document.getElementById("add-statements-btn");
    if (addBtn) {
      addBtn.onclick = () => {
        state.addOpen = !state.addOpen;
        render();
      };
    }
    if (state.addOpen) bindUpload("add-more", async () => {
      state.addOpen = false;
      render();
    });
    const fix = document.getElementById("fix-files");
    if (fix) fix.onclick = () => { state.page = "Statements"; render(); };
    const advanced = document.querySelector("details.advanced");
    if (advanced) {
      advanced.ontoggle = () => {
        state.showAdvanced = advanced.open;
      };
    }
    if (page?.bind) page.bind();
    if (page?.charts) mountCharts(page.charts);
    else lastCharts = null;
  }
}

function render() {
  const scrollY = window.scrollY;
  const panelScroll = document.getElementById("filters-panel")?.scrollTop || 0;
  const bodyScroll = document.querySelector(".filters-panel-body")?.scrollTop || 0;
  if (!state.files.length) {
    if (!state.showUpload) renderTitle();
    else renderUpload();
    return;
  }
  renderApp();
  window.scrollTo(0, scrollY);
  const panel = document.getElementById("filters-panel");
  if (panel) panel.scrollTop = panelScroll;
  const body = document.querySelector(".filters-panel-body");
  if (body) body.scrollTop = bodyScroll;
}

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !state.filtersOpen) return;
  state.filtersOpen = false;
  render();
});

function accountNameScore(name) {
  return name ? accountLabelScore(name) : 0;
}

async function repairSavedDuplicates() {
  const notice = [];
  const byBytes = dropDuplicateContentFiles({
    files: state.files,
    maps: state.maps,
    score: (name) => accountNameScore(accountNameFromFilename(name)),
  });
  if (byBytes.removed.length) {
    state.files = byBytes.files;
    state.maps = byBytes.maps;
    for (const name of byBytes.removed) notice.push(`${name} was stored twice, so one copy was dropped.`);
  }
  parseRows();
  const reports = state.importResult?.reports || [];
  const bySignature = new Map();
  const removeNames = new Set();
  for (const report of reports) {
    if (report.status !== "recognized" || !report.rows_signature) continue;
    const seen = bySignature.get(report.rows_signature);
    if (!seen) {
      bySignature.set(report.rows_signature, report);
      continue;
    }
    const keepNew = accountNameScore(accountNameForFilename(seen.name)) < accountNameScore(accountNameForFilename(report.name));
    const drop = keepNew ? seen : report;
    if (keepNew) bySignature.set(report.rows_signature, report);
    removeNames.add(drop.name);
  }
  if (removeNames.size) {
    let files = state.files;
    let maps = state.maps;
    for (const name of removeNames) {
      const next = removeStatementFile({ files, maps, name });
      files = next.files;
      maps = next.maps;
      notice.push(`${name} held the same rows as another saved file, so it was dropped.`);
    }
    state.files = files;
    state.maps = maps;
    parseRows();
  }
  if (notice.length) await persist();
  return notice;
}

async function boot() {
  applyPaletteToCss();
  const payload = await fetch("data/merchant_rules.json").then((r) => r.json());
  setRules(loadRules(payload));
  await loadBundledSamples();
  const memory = await loadMemory();
  if (memory.status === "loaded") {
    const reconciled = reconcileLoadedFiles(memory.files, memory.maps || {}, state.bundledSamples);
    state.files = reconciled.files;
    state.maps = reconciled.maps;
    state.sampleMode = reconciled.sampleMode;
    state.revision = memory.revision || 0;
    if (reconciled.changed || reconciled.sampleMode) await persist();
    const repaired = await repairSavedDuplicates();
    const rows = parseRows();
    state.page = rows.length ? "Category" : "Statements";
    state.uploadNotice = repaired;
  } else if (memory.status === "rejected") {
    await forgetMemory();
    state.memoryError = BAD_LOAD;
  } else if (memory.status === "unsupported" || memory.status === "error") {
    state.memoryError = UNSUPPORTED;
  }
  render();
}

boot().catch((err) => {
  app.innerHTML = `<div class="wrap"><p class="error">${escapeHtml(err.message || err)}</p></div>`;
});
