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
import { categoryTitle, rangeCaption as rangeCaptionFor, ytdNote as ytdNoteFor } from "./js/range_caption.js";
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
  buildRuleReport,
  categoriesRolledIntoOther,
  dropEdgePartialMonths as dropEdgeCats,
  getLastRuleHits,
  loadTransactions,
} from "./js/plot_categories.js";
import {
  dropEdgePartialMonths as dropEdgeCards,
  loadMonthlyByCard,
  monthlyTotals,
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
const PAGES = ["By category", "By card", "Category averages", "Statements"];
const SAMPLE_FILES = [
  "sample/2026 Journey.csv",
  "sample/2026 Discover.csv",
  "sample/2026 Amex.csv",
];
const MOBILE_NAV = 860;
const MOBILE_CHART = 768;

function isoToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

const state = {
  showUpload: false,
  page: "By category",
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
  keepPartial: false,
  catMode: "merchant",
  avgMode: "merchant",
  catTitle: "",
  cardTitle: "",
  avgTitle: "",
  catTopN: 8,
  avgTopN: 8,
  maWindow: 3,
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
  analyzerAccountsOpen: false,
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

function visibleSpendRows(rows, filters) {
  let matched = matchingSpendRows(rows, { cards: filters.cardSet, dateRange: filters.dateRange });
  if (!state.keepPartial && !filters.ranged) {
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
  return rangeCaptionFor(range);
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
    keepPartial: state.keepPartial,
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
    card: String(card || "").trim() || "Account",
  });
  if (!mappingIsComplete(mapping)) return;
  state.maps[filename] = mapping;
  await persist();
  parseRows();
}

function renderTitle() {
  app.innerHTML = `
    <div class="title-page">
      <h1>Understanding<br>your spending.</h1>
      <p>Credit and debit cards, in one chart.</p>
      <button class="primary" id="get-started">Get started</button>
    </div>`;
  document.getElementById("get-started").onclick = () => {
    state.showUpload = true;
    render();
  };
}

function uploadControls(id) {
  const showSample = !state.files.length || state.sampleMode;
  return `
    <div class="drop" data-drop="${id}">
      <input id="${id}" type="file" accept=".csv,text/csv" multiple>
      <label class="drop-label" for="${id}">
        <strong>Drop CSV statements here</strong>
        <span>or click to choose files. They stay in this browser.</span>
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
      const records = await loadBundledSamples();
      if (records.length !== SAMPLE_FILES.length) {
        throw new Error("Could not load the sample statements");
      }
      state.files = records.map((row) => ({ name: row.name, data: row.data }));
      state.maps = {};
      state.sampleMode = true;
      await after();
    };
  }
}

function renderUpload() {
  app.innerHTML = `
    <div class="upload-page">
      <h1>Upload any of your statements.</h1>
      <p class="lede">A credit or debit card CSV is enough. Several files are fine. Columns are guessed, and you’re asked only if a file can’t be read.</p>
      <ul>
        <li><strong>Stays in this browser.</strong> Nothing is stored on a server, and the files are not kept in a cookie.</li>
        <li><strong>Opens next time.</strong> This browser brings the chart back on its own. Forget the copy from Statements.</li>
        <li><strong>This browser only.</strong> Anyone who uses it can open the app and see the statements.</li>
      </ul>
      ${uploadControls("statement-upload")}
      ${state.memoryError ? `<p class="caption">${escapeHtml(state.memoryError)}</p>` : ""}
    </div>`;
  bindUpload("statement-upload", async () => {
    const rows = parseRows();
    state.page = rows.length ? "By category" : "Statements";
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
      <label class="field">Account name<input data-card value="${escapeHtml(mapping.card || accountNameForFile(name, headers) || "Account")}"></label>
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
    card: root.querySelector("[data-card]").value.trim() || "Account",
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

function columnPills(columnsUsed) {
  const parts = String(columnsUsed || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return `<span class="caption">—</span>`;
  return `<div class="pills">${parts.map((part) => `<span class="pill">${escapeHtml(part)}</span>`).join("")}</div>`;
}

function accountRenameHtml(report) {
  const account = (report.accounts || [])[0] || report.mapping?.card || "Account";
  return `
    <div class="account-rename" data-rename-file="${escapeHtml(report.name)}">
      <label class="field">Account name
        <input data-account-name type="text" value="${escapeHtml(account)}" maxlength="40">
      </label>
      <button class="secondary compact" data-save-account type="button">Save name</button>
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

function statementsReadHtml(recognized) {
  const table = `
    <div class="table-wrap statement-table">
      <table>
        <thead><tr><th>File</th><th>Account</th><th class="num">New rows</th><th>Overlap</th><th>Columns</th><th></th></tr></thead>
        <tbody>
          ${recognized
            .map(
              (r) => `<tr>
                <td>${escapeHtml(r.name)}</td>
                <td>
                  <span class="account-badge">${escapeHtml((r.accounts || []).join(", ") || "—")}</span>
                  ${accountRenameHtml(r)}
                </td>
                <td class="num">${Number(r.rows_kept).toLocaleString("en-US")}</td>
                <td>${duplicateNoteHtml(r) || `<span class="caption">—</span>`}</td>
                <td>${columnPills(r.columns_used)}</td>
                <td><button class="ghost compact" data-remove-file="${escapeHtml(r.name)}" type="button">${r.redundant ? "Remove copy" : "Remove"}</button></td>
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
              <span class="account-badge">${escapeHtml((r.accounts || []).join(", ") || "—")}</span>
              <span class="rows">${Number(r.rows_kept).toLocaleString("en-US")} new rows</span>
            </header>
            ${duplicateNoteHtml(r)}
            ${columnPills(r.columns_used)}
            ${accountRenameHtml(r)}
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
    <p class="caption">${
      state.sampleMode
        ? "These sample files stay in this visit only. Upload your own CSVs to replace them."
        : "Add files, or correct a column guess. A copy stays in this browser until you forget it. Anyone using this browser can open the app and see those statements."
    }</p>
    ${uploadControls("add-statements")}
    <div class="file-actions">
      ${files.length ? `<button class="danger" id="forget" type="button">Forget saved statements</button>` : ""}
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
    body += `<h2>What was read</h2>
      <p><strong>${stats.final.toLocaleString()}</strong> transactions from <strong>${stats.recognized}</strong> file${stats.recognized === 1 ? "" : "s"}
      ${stats.duplicates_removed ? ` · ${stats.duplicates_removed.toLocaleString()} overlapping rows counted once` : ""}</p>`;
    if (recognizedReports.length > 1 && !redundant.length) {
      body += `<p class="caption">Rows that appear in more than one file are counted once, so adding an overlapping export doesn't change the totals.</p>`;
    }
    if (redundant.length) {
      body += `<div class="info"><strong>${redundant.length} file${redundant.length === 1 ? " holds" : "s hold"} no new transactions.</strong>
        They duplicate another saved file, so their rows are counted once. Remove ${redundant.length === 1 ? "it" : "them"} to keep the list tidy.</div>`;
    }
    const recognized = result.reports.filter((r) => r.status === "recognized");
    if (recognized.length) {
      body += statementsReadHtml(recognized);
      body += `<p class="caption">Columns were guessed. Change one below if a file looks wrong.</p>
      <label class="field">Edit columns
        <select id="edit-choice">
          <option value="">—</option>
          ${recognized.map((r) => `<option value="${escapeHtml(r.name)}" ${state.editFile === r.name ? "selected" : ""}>${escapeHtml(r.name)}</option>`).join("")}
        </select>
      </label>`;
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

const PAGE_SHORT = {
  "By category": "Category",
  "By card": "Card",
  "Category averages": "Averages",
  Statements: "Statements",
};

function navButtons() {
  return PAGES.map(
    (page) =>
      `<button type="button" data-page="${page}" aria-current="${state.page === page ? "page" : "false"}"><span class="label-full">${page}</span><span class="label-short">${PAGE_SHORT[page]}</span></button>`,
  ).join("");
}

function ytdNoteHtml(range) {
  if (state.preset !== "ytd" || !range) return "";
  const note = ytdNoteFor(range, isoToday());
  return note ? `<p class="caption ytd-note">${escapeHtml(note)}</p>` : "";
}

function filtersHtml(rows, idPrefix, filters) {
  const cards = cardsFromRows(rows);
  syncSelectedCards(cards);
  const range = currentRange();
  const visible = filters ? visibleSpendRows(rows, filters) : [];
  const keepHint = filters?.ranged
    ? "Partial edge months are trimmed only when Date range is All time."
    : "When this is off, a first or last month with fewer than 20 days of spending is left out.";
  return `
    ${idPrefix ? "" : "<h3>Chart filters</h3>"}
    <p class="caption filters-summary">${visible.length.toLocaleString()} matching transaction${visible.length === 1 ? "" : "s"}</p>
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
    <p class="caption">${range.start || range.end ? `Bounds: ${range.start || "…"} → ${range.end || "…"}` : "Bounds: entire dataset"}</p>
    ${ytdNoteHtml(range)}
    <h3>Cards</h3>
    <div class="cards">
      ${cards
        .map(
          (card) =>
            `<label><input type="checkbox" data-card="${escapeHtml(card)}" ${state.selectedCards.includes(card) ? "checked" : ""}> ${escapeHtml(card)}</label>`,
        )
        .join("")}
    </div>
    <label class="field check-row"><input id="${idPrefix}keep-partial" type="checkbox" ${state.keepPartial ? "checked" : ""}> Keep partial edge months</label>
    <p class="caption keep-partial-note">${keepHint}</p>`;
}

function sidebarHtml(rows, filters) {
  return `
    <aside class="sidebar">
      <h2>Budget</h2>
      <nav class="nav">${navButtons()}</nav>
      ${state.page === "Statements" ? "" : filtersHtml(rows, "", filters)}
    </aside>`;
}

function topbarHtml(rows, filters) {
  const cards = cardsFromRows(rows);
  const showFilters = state.page !== "Statements";
  const active = showFilters && filtersAreActive(cards);
  return `
    <header class="topbar">
      <div class="topbar-row">
        <h2>Budget</h2>
        ${
          showFilters
            ? `<button class="ghost compact filters-toggle" id="filters-toggle" type="button" aria-expanded="${state.filtersOpen ? "true" : "false"}" aria-controls="filters-panel">Filters${active ? `<span class="dot" aria-label="Filters active"></span>` : ""}</button>`
            : ""
        }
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
  const keep = document.getElementById(`${prefix}keep-partial`);
  if (keep) {
    keep.onchange = () => {
      state.keepPartial = keep.checked;
      resetDrillState(state);
      render();
    };
  }
}

function bindSidebar(rows) {
  document.querySelectorAll("[data-page]").forEach((btn) => {
    btn.onclick = () => {
      state.page = btn.dataset.page;
      state.filtersOpen = false;
      resetDrillState(state);
      render();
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
  const toggle = document.getElementById("filters-toggle");
  const closeFilters = () => {
    state.filtersOpen = false;
    render();
  };
  if (toggle) {
    toggle.onclick = () => {
      state.filtersOpen = !state.filtersOpen;
      render();
    };
  }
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
    bank: "Bank",
    refined: "Refined",
    delta: "Delta",
    from: "From",
    to: "To",
    count: "Count",
    dollars: "Dollars",
    avg_per_month: "Avg / month",
    period_total: "Period total",
    card: "Card",
    file: "File",
    account: "Account",
    rows: "Rows",
    columns: "Columns",
  };
  return labels[key] || key.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function tableHtml(rows, columns) {
  if (!rows.length) return `<p class="caption">None.</p>`;
  const moneyKeys = new Set(["total", "bank", "refined", "delta", "dollars", "avg_per_month", "period_total"]);
  const numericKeys = new Set([...moneyKeys, "count"]);
  return `<div class="table-wrap"><table><thead><tr>${columns
    .map((c) => `<th class="${numericKeys.has(c) ? "num" : ""}">${escapeHtml(titleCaseHeader(c))}</th>`)
    .join("")}</tr></thead><tbody>
    ${rows
      .map(
        (row) => `<tr>${columns
          .map((c) => {
            if (moneyKeys.has(c)) {
              const n = Number(row[c]);
              const deltaClass = c === "delta" ? (n > 0 ? " delta-pos" : n < 0 ? " delta-neg" : "") : "";
              return `<td class="num${deltaClass}">${escapeHtml(moneyExact(n))}</td>`;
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

function chartTitleField(id, value) {
  return `
    <label class="field grow chart-title-field">Chart title (optional)<input id="${id}" type="text" value="${escapeHtml(value)}"></label>
    <details class="title-toggle">
      <summary>Chart title</summary>
      <label class="field">Optional title<input id="${id}-mobile" type="text" value="${escapeHtml(value)}"></label>
    </details>`;
}

function bindChartTitle(id, setter) {
  const desktop = document.getElementById(id);
  const mobile = document.getElementById(`${id}-mobile`);
  const apply = (el) => {
    if (!el) return;
    el.onchange = (e) => {
      setter(e.target.value);
      render();
    };
  };
  apply(desktop);
  apply(mobile);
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
      if (state.page === "By card" && state.cardBarMode === "auto") render();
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
function analyzerSection(loaded, filters) {
  const model = buildSpendAnalyzerModel({
    rows: loaded,
    month: state.analyzerMonth,
    tab: state.analyzerTab,
    year: state.analyzerYear,
    all: state.analyzerAll,
    today: isoToday(),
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
        model.monthName,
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

  const range = filters.ranged ? rangeCaption(filters.dateRange) : "";
  const subtitle = range && range !== "all time" ? `Spending by ${model.tab} · ${range}` : `Spending by ${model.tab}`;

  const allCards = cardsFromRows(filters.rows || []);
  const selectedCards = allCards.filter((card) => !filters.cardSet || filters.cardSet.has(card));
  const accountsLabel =
    selectedCards.length === allCards.length
      ? "All accounts"
      : selectedCards.length === 0
        ? "No accounts"
        : selectedCards.length === 1
          ? selectedCards[0]
          : `${selectedCards.length} accounts`;

  const html = spendAnalyzerHtml({
    model,
    subtitle,
    note: state.preset === "ytd" ? ytdNoteFor(filters.dateRange, isoToday()) : "",
    accounts: {
      label: accountsLabel,
      cards: allCards,
      selected: selectedCards,
      open: state.analyzerAccountsOpen,
    },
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
        onAccountsToggle() {
          state.analyzerAccountsOpen = !state.analyzerAccountsOpen;
          render();
        },
        onCardToggle(card, checked) {
          const current = new Set(selectedCards);
          if (checked) current.add(card);
          else current.delete(card);
          state.selectedCards = allCards.filter((name) => current.has(name));
          resetDrillState(state);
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
    if (!state.keepPartial && !filters.ranged) loaded = dropEdgeCats(loaded);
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
  const title =
    state.catTitle.trim() ||
    (filters.ranged ? categoryTitle(filters.dateRange, { fallback: "Spending by category" }) : null);
  const model = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: state.catTopN,
    title,
    always,
  });
  const grand = Object.values(totals).reduce((a, b) => a + b, 0);
  const report = buildRuleReport({
    cards: filters.cardSet,
    dateRange: filters.dateRange,
    rows,
    dropVenmoPaybacks: false,
  });
  const compare = [...new Set([...Object.keys(report.bank_totals), ...Object.keys(report.refined_totals)])]
    .sort((a, b) => (report.refined_totals[b] || report.bank_totals[b] || 0) - (report.refined_totals[a] || report.bank_totals[a] || 0))
    .map((cat) => {
      const bank = report.bank_totals[cat] || 0;
      const refined = report.refined_totals[cat] || 0;
      return { category: cat, bank: bank.toFixed(2), refined: refined.toFixed(2), delta: (refined - bank).toFixed(2) };
    })
    .filter((row) => Number(row.bank) || Number(row.refined));

  const analyzer = analyzerSection(loaded, filters);

  const html = `
    <div class="row">
      <label class="field grow">Categorization
        <select id="cat-mode">
          <option value="merchant" ${mode === "merchant" ? "selected" : ""}>Merchant rules + bank</option>
          <option value="bank" ${mode === "bank" ? "selected" : ""}>Bank only (normalized)</option>
          <option value="raw" ${mode === "raw" ? "selected" : ""}>Raw bank labels</option>
        </select>
      </label>
      ${chartTitleField("cat-title", state.catTitle)}
    </div>
    <p class="caption help-copy">Core categories always shown as their own series: ${CORE_CATEGORIES.join(", ")}. Everything else beyond the named-count limit is rolled into Other.</p>
    ${analyzer.html}
    <div id="charts-root" class="charts-root"></div>
    <label class="field">Named categories (rest → Other)
      <input id="cat-topn" type="range" min="1" max="${nCats}" value="${Math.min(state.catTopN, nCats)}">
      <span id="cat-topn-val">${Math.min(state.catTopN, nCats)}</span>
    </label>
    ${metricsHtml([
      { label: "Total spend", value: money(grand) },
      { label: "Named / total cats", value: `${named.length} / ${categories.length}` },
      { label: "In Other", value: `${remainder.length} · ${money(otherTotal)}` },
      { label: "Rule matches", value: useRules ? String(getLastRuleHits()) : "—" },
    ])}
    <details ${remainder.length ? "open" : ""}>
      <summary>Categories rolled into Other (${remainder.length})</summary>
      ${tableHtml(otherDetail.map((r) => ({ category: r.category, total: Number(r.total).toFixed(2) })), ["category", "total"])}
      <p><strong>Named on chart</strong></p>
      <p>${escapeHtml(named.join(", ") || "—")}</p>
    </details>
    <details>
      <summary>All categories (by total)</summary>
      ${tableHtml(
        sortRowsDescending(
          Object.entries(totals).map(([category, total]) => ({ category, total })),
          "total",
        ).map(({ category, total }) => ({
          category,
          total: total.toFixed(2),
          on_chart: named.includes(category) ? "named" : "in Other",
        })),
        ["category", "total", "on_chart"],
      )}
    </details>
    <details>
      <summary>Merchant rules report (bank vs refined)</summary>
      ${tableHtml(compare, ["category", "bank", "refined", "delta"])}
      <p class="caption">Rule matches: ${report.rule_hits}</p>
      <p><strong>Top reclassifications</strong></p>
      ${tableHtml(
        report.transitions.slice(0, 25).map((t) => ({
          from: t.from,
          to: t.to,
          count: t.count,
          dollars: Number(t.dollars).toFixed(2),
        })),
        ["from", "to", "count", "dollars"],
      )}
    </details>`;
  return { html, charts: { kind: "category", model, rows: loaded }, bind() {
    document.getElementById("cat-mode").onchange = (e) => { state.catMode = e.target.value; resetDrillState(state); render(); };
    bindChartTitle("cat-title", (value) => { state.catTitle = value; });
    document.getElementById("cat-topn").oninput = (e) => {
      state.catTopN = Number(e.target.value);
      document.getElementById("cat-topn-val").textContent = state.catTopN;
    };
    document.getElementById("cat-topn").onchange = () => { resetDrillState(state); render(); };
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
    if (!state.keepPartial && !filters.ranged) loaded = dropEdgeCats(loaded);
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
  const title =
    state.avgTitle.trim() ||
    (filters.ranged ? categoryTitle(filters.dateRange, { fallback: "Average monthly spend by category" }) : null);
  const model = buildAveragesChartModel(categories, totals, months, monthly, {
    topN: state.avgTopN,
    title,
    always,
  });
  const grand = Object.values(totals).reduce((a, b) => a + b, 0);
  const html = `
    <div class="row">
      <label class="field grow">Categorization
        <select id="avg-mode">
          <option value="merchant" ${mode === "merchant" ? "selected" : ""}>Merchant rules + bank</option>
          <option value="bank" ${mode === "bank" ? "selected" : ""}>Bank only (normalized)</option>
          <option value="raw" ${mode === "raw" ? "selected" : ""}>Raw bank labels</option>
        </select>
      </label>
      ${chartTitleField("avg-title", state.avgTitle)}
    </div>
    <p class="caption help-copy">Average = category total ÷ number of months in the selected date range (months with $0 still count). Core categories always shown: ${CORE_CATEGORIES.join(", ")}.</p>
    <div id="charts-root" class="charts-root"></div>
    <label class="field">Named categories (rest → Other)
      <input id="avg-topn" type="range" min="1" max="${nCats}" value="${Math.min(state.avgTopN, nCats)}">
      <span>${Math.min(state.avgTopN, nCats)}</span>
    </label>
    ${metricsHtml([
      { label: "Total spend", value: money(grand) },
      { label: "Avg / month (all)", value: money(grand / nMonths) },
      { label: "Named / total cats", value: `${named.length} / ${categories.length}` },
      { label: "In Other", value: `${remainder.length} · ${money(otherTotal)}` },
    ])}
    <details ${remainder.length ? "open" : ""}>
      <summary>Categories rolled into Other (${remainder.length})</summary>
      ${tableHtml(otherDetailTotals, ["category", "avg_per_month", "period_total"])}
      <p><strong>Named on chart</strong></p>
      <p>${escapeHtml(named.join(", ") || "—")}</p>
    </details>
    <details>
      <summary>Average monthly spend by category</summary>
      ${tableHtml(
        sortRowsDescending(
          Object.entries(averages).map(([category, avg]) => ({
            category,
            avg,
            period_total: totals[category] || 0,
          })),
          "avg",
        ).map(({ category, avg, period_total }) => ({
          category,
          avg_per_month: avg.toFixed(2),
          period_total: period_total.toFixed(2),
          on_chart: named.includes(category) ? "named" : "in Other",
        })),
        ["category", "avg_per_month", "period_total", "on_chart"],
      )}
    </details>`;
  return { html, charts: { kind: "averages", model, rows: loaded }, bind() {
    document.getElementById("avg-mode").onchange = (e) => { state.avgMode = e.target.value; resetDrillState(state); render(); };
    bindChartTitle("avg-title", (value) => { state.avgTitle = value; });
    document.getElementById("avg-topn").onchange = (e) => { state.avgTopN = Number(e.target.value); resetDrillState(state); render(); };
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
    if (!state.keepPartial && !filters.ranged) {
      [months, data] = dropEdgeCards(months, data, { rows, cards: filters.cardSet });
    }
    if (!months.length) return { html: `<div class="warn">No months left to plot after filtering.</div>` };
    let win = Number(state.maWindow) || 3;
    let note = "";
    if (win > months.length) {
      win = Math.max(1, months.length);
      note = `<p class="caption">MA window reduced to ${win} (only ${months.length} month(s)).</p>`;
    }
    const title =
      state.cardTitle.trim() ||
      (filters.ranged ? categoryTitle(filters.dateRange, { fallback: "Monthly spending" }) : null);
    const barmode = effectiveCardBarMode();
    const model = buildCardChartModel(months, cardNames, data, { window: win, title, barmode });
    const cardRows = keepMonths(
      cardSpendTransactions(rows, { cards: filters.cardSet, dateRange: filters.dateRange }),
      months,
    );
    const totals = monthlyTotals(months, cardNames, data);
    const total = totals.reduce((a, b) => a + b, 0);
    const avg = totals.length ? total / totals.length : 0;
    const html = `
      <div class="row">
        <label class="field">MA window (months)<input id="ma-window" type="number" min="1" value="${state.maWindow}"></label>
        <div class="field">Bar mode
          <div class="seg" role="group" aria-label="Bar mode">
            <button type="button" data-barmode="stack" aria-pressed="${barmode === "stack" ? "true" : "false"}">Stacked</button>
            <button type="button" data-barmode="group" aria-pressed="${barmode === "group" ? "true" : "false"}">Grouped</button>
          </div>
        </div>
        ${chartTitleField("card-title", state.cardTitle)}
      </div>
      ${note}
      <div id="charts-root" class="charts-root"></div>
      ${metricsHtml([
        { label: "Total spend", value: money(total) },
        { label: "Monthly avg", value: money(avg) },
        { label: "Months", value: String(months.length) },
        { label: "Cards", value: String(cardNames.length) },
      ])}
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
      </details>`;
    return { html, charts: { kind: "card", model, rows: cardRows }, bind() {
      document.getElementById("ma-window").onchange = (e) => { state.maWindow = Number(e.target.value) || 3; resetDrillState(state); render(); };
      bindChartTitle("card-title", (value) => { state.cardTitle = value; });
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
    const heading =
      state.page === "By card" ? "Spending by card" : state.page === "By category" ? "Spending by category" : "Category averages";
    main = `
      ${sampleBannerHtml()}
      ${unread.length ? `<div class="warn">Couldn’t read ${escapeHtml(unread.map((r) => r.name).join(", "))}.</div>
        <button class="ghost" id="fix-files" type="button">Fix those files</button>` : ""}
      ${stale ? `<p class="as-of-stale">More than two months old. Upload a newer statement if you have one.</p>` : ""}
      <div class="page-head">
        <div>
          <h1>${heading}</h1>
          <p class="caption filter-caption">${escapeHtml(transactionCaption(rows, filters))}</p>
        </div>
        <div class="head-actions">
          <button class="secondary compact" id="add-statements-btn" type="button" aria-expanded="${state.addOpen ? "true" : "false"}"><span class="label-full">Add statements</span><span class="label-short">Add</span></button>
        </div>
      </div>
      <div class="add-drawer ${state.addOpen ? "" : "hidden"}" id="add-drawer">
        <p class="caption">${
          state.sampleMode
            ? "Uploading your own CSVs replaces these sample statements."
            : "Added to the ones already open, and kept in this browser."
        }</p>
        ${uploadControls("add-more")}
      </div>
    `;
    if (state.page === "By card") page = cardPage(rows, filters);
    else if (state.page === "By category") page = categoryPage(rows, filters);
    else page = averagesPage(rows, filters);
    main += page.html;
  }

  app.innerHTML = `<div class="layout">${topbarHtml(rows, filters)}${sidebarHtml(rows, filters)}<main class="main">${main}</main></div>`;
  bindSidebar(rows);
  if (state.page === "Statements") {
    bindUpload("add-statements", async () => render());
    const forget = document.getElementById("forget");
    if (forget) {
      forget.onclick = async () => {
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
    const edit = document.getElementById("edit-choice");
    if (edit) {
      edit.onchange = () => {
        state.editFile = edit.value;
        render();
      };
    }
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
    state.page = rows.length ? "By category" : "Statements";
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
