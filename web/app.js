/** Static budget dashboard. All parsing and charts run in this browser. */

import {
  cardSetFromSelection,
  filtersAreActive as computeFiltersAreActive,
  matchingSpendRows,
  resolveSelectedCards,
} from "./js/chart_filters.js";
import {
  BANK,
  CARD,
  accountKindLabel,
  bankAccountName,
} from "./js/bank_accounts.js";
import {
  INCOME,
  INVESTING,
  REFUND,
  TRANSFER,
  buildFlowModel,
  flowForRow,
} from "./js/flow.js";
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
  INVESTING_CATEGORY,
  ONE_OFFS,
  aggregate,
  categoriesRolledIntoOther,
  colorForCategory,
  displayCategoryFor,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "./js/plot_categories.js";
import {
  dropEdgePartialMonths as dropEdgeCards,
  loadMonthlyByCard,
} from "./js/plot_spending.js";
import { buildAveragesChartModel, buildCardChartModel, buildCategoryChartModel } from "./js/chart_models.js";
import { mountAveragesCharts, mountCardCharts, mountCategoryCharts, resetDrillState } from "./js/chart_view.js";
import { cardSpendTransactions, formatTxDate, keepMonths } from "./js/drilldown.js";
import { buildSpendAnalyzerModel } from "./js/spend_analyzer.js";
import {
  bankBalances,
  buildCashFlowModel,
  hasBankAccount,
  monthCountLabel,
} from "./js/cash_flow.js";
import {
  balanceChartHtml,
  chartHtml as cashChartHtml,
  emptyStateHtml as cashEmptyStateHtml,
  monthDetailHtml,
  mountBalanceChart,
  summaryHtml as cashSummaryHtml,
} from "./js/cash_flow_view.js";
import { analyzerTxRows, bindSpendAnalyzer, spendAnalyzerHtml } from "./js/spend_analyzer_view.js";
import { applyPaletteToCss, cardColor } from "./js/palette.js";
import { buildCoverageModel } from "./js/coverage.js";
import { mountCoverage, statusTone } from "./js/coverage_view.js";
import { TX_PAGE_SIZE, transactionListHtml } from "./js/tx_list.js";
import { accountLabelScore, assignTransactionIds } from "./js/dedupe.js";
import {
  countDecisions,
  addCategory,
  decisionFor,
  emptyDecisions,
  exportDecisions,
  importDecisions,
  listDecisions,
  merchantKey,
  merchantName,
  normalizeDecisions,
  orphanedTransactions,
  relinkDecision,
  removeDecision,
  renameCategory,
  setCategoryRename,
  setMerchantDecision,
  setSeriesDecision,
  setTransactionDecision,
  DECISION_VERSION,
  DECIDABLE_VIEWS,
} from "./js/decisions.js";
import {
  counterpartyName,
  detectSeries,
  isWorthShowing,
  listSeries,
  repaymentSuggestions,
  savedRuleId,
  seriesForRow,
  seriesLine,
  seriesRuleFor,
  seriesRuleLabel,
  seriesWhen,
} from "./js/repeating.js";
import { loadDecisions, saveDecisions, forgetDecisions } from "./js/decisions_store.js";
import {
  changesListHtml,
  editSheetHtml,
  flowNoticeHtml,
  flowReviewHtml,
  hiddenListHtml,
  repeatingListHtml,
  shareLabel,
  toastHtml,
} from "./js/decisions_view.js";
import {
  allCategoriesOn,
  defaultOffCategories,
  disableCategory,
  disabledCategories,
  enableCategory,
  excludedLine,
  hasUserDisabled,
  normalizeSwitches,
  pruneSwitches,
  renameInSwitches,
} from "./js/category_toggles.js";
import { categoryList, sheetCategoryList } from "./js/category_list.js";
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
// Order of the views, shared by the desktop rail and the mobile tabs. Averages
// sits before Cards because it answers the more common question — "what does a
// month usually cost" — and Cards is the narrower drill-in.
const PAGES = ["Category", "Averages", "Cards", "Statements"];
/** The privacy page link. Quiet by design: there when it is looked for. */
const PRIVACY_LINK = '<a href="privacy.html">🔒 Privacy &amp; security</a>';
const SAMPLE_FILES = [
  "sample/2026 Journey.csv",
  "sample/2026 Discover.csv",
  "sample/2026 Amex.csv",
  // A bank account, so the sample shows what a checking statement does now:
  // imported, listed and covered, with its spending waiting for a later step.
  "sample/2026 Checking.csv",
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
  coverage: null,
  uploadNotice: [],
  memoryError: "",
  revision: 0,
  preset: "ytd",
  customFrom: `${new Date().getFullYear()}-01-01`,
  customTo: isoToday(),
  selectedCards: null,
  knownCards: [],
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
  analyzerRow: null,
  analyzerMonthOpen: false,
  analyzerYear: null,
  parsedRows: [],
  ytdRange: null,
  decisions: emptyDecisions(),
  decisionsError: "",
  sheet: null,
  sheetDraft: null,
  toast: "",
  undo: null,
  hiddenOpen: false,
  changesOpen: false,
  // Repeating payments: the detected series, which one is being filed, and
  // whether the list is open. Detected on every load, never stored: the rows
  // are the evidence, and a stored copy would go stale the moment a statement
  // is added.
  series: [],
  seriesOpen: false,
  seriesSheet: null,
  // Incoming series that look like a split of a bill the visitor paid. Offered,
  // never applied: a wrong guess here would quietly change the totals.
  suggestions: [],
  // The flow review: which side of the matched/unmatched notice is open.
  flowReviewOpen: false,
  flows: null,
  // "spending" or "cashflow": one switch at the top of the app, remembered.
  mode: "spending",
  cfMonth: null,
  cfGroup: null,
  categorySwitches: { off: [], on: [] },
  categoryFilterOpen: false,
};

const app = document.getElementById("app");

function money(n) {
  const value = Number(n) || 0;
  const abs = Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 0 });
  // A negative reads "−$500", never "$-500".
  return value < 0 ? `−$${abs}` : `$${abs}`;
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
    state.flows = null;
    state.series = [];
    state.suggestions = [];
    return [];
  }
  const files = state.files.map((item) => [item.name, decodeCsvBytes(item.data)]);
  const result = importStatementFiles(files, state.maps);
  state.importResult = result;
  // Number the charges once, after dedupe, so a decision saved on one visit is
  // found again on the next.
  const rows = assignTransactionIds(result.transactions);
  // What each row is, and which rows are two halves of one transfer. Built here
  // so every view reads the same answer, and so a decision on one row can take
  // that row out of the matching for everything else. Detection runs afresh on
  // every load, which is how a row saved before a firm was recognised picks the
  // new answer up on reload.
  state.flows = buildFlowModel({
    rows,
    decisions: state.decisions,
    flowFor: (row) => decisionFor(state.decisions, row).flow,
    // Which category a repayment pays back, so the flow knows what to reduce.
    repaymentFor: (row) => decisionFor(state.decisions, row).repaymentFor,
  });
  // The repeating payments in these rows. Read from the flows, so a card payment
  // with no statement and a move to savings are not offered as bills.
  state.series = detectSeries(rows, { flowFor: (row) => flowForRow(state.flows, row) });
  // An incoming series that looks like a split of a bill. This is what makes
  // "half the rent came back" one tap rather than a search.
  state.suggestions = repaymentSuggestions(state.series);
  return rows;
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

/**
 * The accounts the spending views can show.
 *
 * Every account that has at least one spending row: a card, and now a bank
 * account too. An account whose rows are all transfers or income (a savings
 * account that only ever receives a move) would be a switch that changes
 * nothing, so it is left out of the filter — the Statements page still lists it
 * and the coverage timeline still has its row.
 */
function spendCardsFromRows(rows) {
  const spending = new Set();
  for (const row of rows) {
    const flow = flowForRow(state.flows, row);
    if (flow && (flow.kind === TRANSFER || flow.kind === INCOME || flow.kind === REFUND)) continue;
    const card = String(row.card || "").trim();
    if (card) spending.add(card);
  }
  return [...spending].sort();
}

function selectedCardSet(cards) {
  return cardSetFromSelection(state.selectedCards, cards);
}

/**
 * Keep the selection in step with the cards that exist.
 *
 * A card the visitor has not seen before (a rename, or a new upload) counts as
 * selected. Without this, renaming a card made the new name arrive unselected
 * and its charts silently disappeared, and a card that was selected before the
 * rename would have been dropped.
 */
function syncSelectedCards(cards) {
  const previous = state.knownCards || [];
  const fresh = cards.filter((card) => !previous.includes(card));
  const resolved = resolveSelectedCards(state.selectedCards, cards);
  state.selectedCards = [...new Set([...resolved, ...fresh])].filter((card) => cards.includes(card));
  state.knownCards = [...cards];
}

/**
 * Edge months are trimmed only for an unbounded "All time" view; any explicit
 * range keeps its own first and last month. This used to be a checkbox.
 */
function trimsEdgeMonths(filters) {
  return !filters.ranged;
}

/**
 * The category a row is shown under, the visitor's own answer included.
 *
 * ``displayCategoryFor`` reads the statement; this reads the decision first, so
 * a charge filed as Investing is Investing in the cash flow, in the caption and
 * in the switches — one answer everywhere, which is the promise the sheet makes.
 *
 * A row the detection read as money invested is filed as Investing even when
 * the statement gave it no category, which is what the sheet's "current" chip,
 * the Filters switch and the transaction lists read. The flow is rebuilt on
 * every load, so a stored row picks a newly recognised firm up on reload.
 */
function shownCategoryFor(row) {
  const decided = decisionFor(state.decisions, row).category;
  if (decided) return renameCategory(state.decisions, decided);
  const shown = displayCategoryFor(row);
  // "Uncategorized" is not an answer: a bank that gives no category has told us
  // nothing, so the flow's reading is the better one.
  if (shown && shown !== "Uncategorized") return shown;
  return flowForRow(state.flows, row)?.kind === INVESTING ? INVESTING_CATEGORY : shown;
}

function visibleSpendRows(rows, filters) {
  const disabled = categoriesOff();
  let matched = matchingSpendRows(rows, {
    cards: filters.cardSet,
    dateRange: filters.dateRange,
    flows: state.flows,
    // A category switched off is out of the charts, so it is out of the count
    // beside them; otherwise a charge filed as Investing would be promised in
    // the caption and missing from the picture.
    isOff: (row) => disabled.has(shownCategoryFor(row)),
  });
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
  // The denominator is the rows the charts could count, not every imported row:
  // a transfer between the owner's own accounts and money arriving are listed on
  // Statements but are not spending, so counting them here would promise
  // transactions the page never shows. Money moved into a brokerage counts the
  // same way: it is a transaction the lists show, and not a spending one unless
  // the Investing switch is on.
  const disabled = categoriesOff();
  const countable = rows.filter((row) => {
    const flow = flowForRow(state.flows, row);
    if (flow && (flow.kind === TRANSFER || flow.kind === INCOME || flow.kind === REFUND)) return false;
    return !disabled.has(shownCategoryFor(row));
  }).length;
  const count =
    visible.length === countable
      ? visible.length.toLocaleString("en-US")
      : `${visible.length.toLocaleString("en-US")} of ${countable.toLocaleString("en-US")}`;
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
    // One-offs starting off is the default, not a filter the visitor applied.
    categoriesOff: hasUserDisabled(state.categorySwitches),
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
  const bank = report.account_kind === BANK;
  const mapping = fileMapping({
    ...report.mapping,
    // The visitor's answer is the whole name, so it is kept as written rather
    // than re-suffixed with the last four digits they may have just removed.
    card: String(card || "").trim() || (bank ? "Bank account" : "Card"),
  });
  if (!mappingIsComplete(mapping)) return;
  state.maps[filename] = mapping;
  await persist();
  parseRows();
}

/**
 * Re-read one file as the other kind of account.
 *
 * The switch is a correction to a guess, so it is stored with the file's
 * mapping like any other column fix and survives a reload. A bank account gets
 * its last four digits appended when its name is still the one the import
 * guessed, so it reads "Checking ••3756" the moment it becomes a bank account.
 */
async function setAccountKind(filename, kind) {
  const report = (state.importResult?.reports || []).find((row) => row.name === filename);
  if (!report?.mapping) return;
  const next = kind === BANK ? BANK : CARD;
  if ((report.account_kind === BANK ? BANK : CARD) === next) return;
  const base = String(report.mapping.card || "").trim();
  const last4 = report.account_last4 || "";
  const mapping = fileMapping({
    ...report.mapping,
    account_kind: next,
    // A bank statement keeps its deposits; a card statement's own convention is
    // whatever the file already used, so only the bank side is set here.
    spend_only: next === BANK ? false : report.mapping.spend_only,
    card:
      next === BANK
        ? bankAccountName(base || accountNameForFile(filename, report.headers), last4)
        : base,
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
      <p class="quiet-link"><a href="privacy.html">🔒 Privacy &amp; security</a></p>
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
  const bank = mapping.account_kind === BANK;
  const nameLabel = bank ? "Account name" : "Card name";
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
          ${pick("Running balance", "balance")}
          ${pick("Debit / credit type", "direction")}
        </div>
      </div>
      <label class="field">${nameLabel}<input data-card value="${escapeHtml(mapping.card || accountNameForFile(name, headers) || "Card")}"></label>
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
  const existing = state.maps[name] || state.importResult?.reports?.find((r) => r.name === name)?.mapping;
  const bank = existing?.account_kind === BANK;
  return fileMapping({
    card: root.querySelector("[data-card]").value.trim() || "Card",
    amount_mode: mode,
    columns,
    // A bank statement keeps its deposits whatever the box says: dropping every
    // negative row would leave the account with only half of its activity.
    spend_only: bank ? false : root.querySelector("[data-spend]").checked,
    invert_amount: root.querySelector("[data-invert]").checked,
    account_kind: bank ? BANK : CARD,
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
  // The control is a name either way; only the word changes, because a bank
  // account is not a card.
  const label = accountKindLabel(report.account_kind) === "Bank account" ? "Account name" : "Card name";
  return `
    <div class="account-rename" data-rename-file="${escapeHtml(report.name)}">
      <label class="field">${labelled ? label : `<span class="sr-only">${label}</span>`}
        <input data-account-name type="text" value="${escapeHtml(card)}" maxlength="40" aria-label="${label}">
      </label>
      <button class="secondary compact" data-save-account type="button">Save</button>
    </div>`;
}

/**
 * The Card / Bank account switch for one file.
 *
 * Detection gets it right for every layout the app knows, but a visitor who
 * knows their own export can correct it, and the file is re-read with the other
 * convention straight away.
 */
function accountKindHtml(report) {
  const kind = report.account_kind === BANK ? BANK : CARD;
  return `
    <div class="kind-pick" role="group" aria-label="Account kind">
      ${[CARD, BANK]
        .map(
          (value) => `<button type="button" class="kind-btn" data-account-kind="${value}" data-kind-file="${escapeHtml(report.name)}" aria-pressed="${kind === value ? "true" : "false"}">${escapeHtml(accountKindLabel(value))}</button>`,
        )
        .join("")}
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
        <thead><tr><th>File</th><th>Account</th><th>Kind</th><th class="num">New rows</th>${anyOverlap ? "<th>Overlap</th>" : ""}<th></th></tr></thead>
        <tbody>
          ${recognized
            .map(
              (r) => `<tr>
                <td>${escapeHtml(r.name)}</td>
                <td>${cardRenameHtml(r, { labelled: false })}</td>
                <td>${accountKindHtml(r)}</td>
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
            ${accountKindHtml(r)}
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

/**
 * One file per recognised report, in the shape buildCoverageModel() wants.
 *
 * Deliberately built from every report rather than the filtered rows: coverage
 * is about which statements are in the folder, so the date filter and the
 * spending-only rules must not shrink it.
 */
function coverageFiles(reports) {
  return (reports || [])
    .filter((report) => report.status === "recognized")
    .map((report) => ({
      name: report.name,
      card: (report.accounts || [])[0] || report.mapping?.card || "Card",
      // A bank account is its own row on the timeline, and never merged with a
      // card that happens to share its last four digits.
      kind: report.account_kind === BANK ? BANK : CARD,
      dates: report.dates || [],
      count: Number(report.rows_kept) || (report.dates || []).length,
    }))
    .filter((file) => file.dates.length || file.period);
}

/**
 * The Statements "Coverage" block: a one-line verdict plus the timeline.
 *
 * Kept quiet on purpose. The summary carries the answer, the chart shows where,
 * and nothing here is a control — the upload zone right above is the action.
 */
function coverageSectionHtml() {
  const model = state.coverage;
  if (!model || !model.cards.length) return "";
  return `
    <section class="coverage" aria-labelledby="coverage-title">
      <div class="coverage-head">
        <h2 id="coverage-title">Coverage</h2>
        <p class="coverage-summary">${escapeHtml(model.summary)}</p>
      </div>
      <div id="coverage-chart" class="coverage-chart"></div>
      <ul class="coverage-status">
        ${model.cards
          .map(
            (card) => `<li class="coverage-status-row ${statusTone(card.status)}">
              <span class="coverage-dot" style="background:${escapeHtml(card.color)}"></span>
              <span class="coverage-card">${escapeHtml(card.name)}</span>
              <span class="coverage-verdict">${escapeHtml(card.status.label)}</span>
            </li>`,
          )
          .join("")}
      </ul>
      <p class="caption coverage-hint">Tap or hover a stretch to see its dates, and which files cover it.</p>
    </section>`;
}

function renderStatements() {
  parseRows();
  const result = state.importResult;
  const files = state.files;
  const recognizedReports = (result?.reports || []).filter((r) => r.status === "recognized");
  const redundant = recognizedReports.filter((r) => r.redundant);
  const allCards = cardsFromRows(parseRows());
  // The card filter narrows the chart's spending rows, but coverage is about
  // which statements are in the folder: a bank account's row stays whatever the
  // filter says, because its spending is not in the chart to be filtered.
  const bankCards = new Set(
    recognizedReports.filter((r) => r.account_kind === BANK).map((r) => (r.accounts || [])[0] || r.mapping?.card),
  );
  const coveredCards = [...new Set([...(selectedCardSet(allCards) || []), ...bankCards])].filter(
    (card) => card && allCards.includes(card),
  );
  state.coverage = buildCoverageModel({
    files: coverageFiles(result?.reports),
    cards: allCards,
    colorFor: (card, index) => cardColor(card, index),
    onlyCards: coveredCards.length ? coveredCards : [],
  });
  let body = `
    <h1>Statements</h1>
    ${sampleBannerHtml()}
    ${modeSwitchHtml()}
    ${uploadNoticeHtml()}
    ${flowNoticeHtml({ model: state.flows, open: state.flowReviewOpen })}
    ${coverageSectionHtml()}
    ${uploadControls("add-statements")}
    <p class="quiet-link">${PRIVACY_LINK}</p>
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
  const cards = spendCardsFromRows(rows);
  // Only the spending accounts are offered as switches, but the selection keeps
  // every account: dropping a bank name here would hide its coverage row.
  syncSelectedCards(cardsFromRows(rows));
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
    </div>
    ${categoryTogglesHtml(rows, idPrefix)}`;
}

/** Every category with its colour and a switch, One-offs first. */
function categoryTogglesHtml(rows, idPrefix) {
  const disabled = disabledCategories(state.categorySwitches);
  const names = displayCategories();
  const anyOff = disabled.size > 0;
  return `
    <div class="cat-toggle-head">
      <h3>Categories</h3>
      <button type="button" class="ghost compact" data-categories-all-on ${anyOff ? "" : "disabled"}>All on</button>
    </div>
    <p class="caption cat-toggle-note">Switched off means left out of the totals and charts. The charges stay in the lists, so you can still find and change them.</p>
    <div class="cat-toggles">
      ${names
        .map((name) => {
          const on = !disabled.has(name);
          return `
        <label class="cat-toggle${on ? "" : " off"}">
          <span class="cat-toggle-swatch" style="background:${escapeHtml(colorForCategory(state.decisions, name, 0))}"></span>
          <span class="cat-toggle-name">${escapeHtml(name)}</span>
          <input type="checkbox" role="switch" data-category-toggle="${escapeHtml(name)}" ${on ? "checked" : ""} aria-label="${escapeHtml(name)}">
        </label>`;
        })
        .join("")}
    </div>`;
}

/**
 * The display categories the app offers anywhere it asks for one.
 *
 * One source for the sheet, the Filters switches and the "Your changes"
 * category chips, so a category a visitor can switch off is the same one they
 * can file a charge under. The list is built in ``category_list.js``; it is the
 * union of the built-in names, the names the statements use, and every name a
 * saved decision mentions — which is what makes a category created in the sheet
 * (or carried in by a backup) appear in Filters.
 */
function displayCategories() {
  return categoryList({ rows: state.parsedRows, decisions: state.decisions });
}

function sidebarHtml() {
  return `
    <aside class="sidebar">
      <button class="brand" id="brand-home" type="button">Budget</button>
      ${state.mode === "cashflow" ? "" : `<nav class="nav">${navButtons()}</nav>`}
    </aside>`;
}

function filtersButtonHtml(active, { id = "", className = "" } = {}) {
  return `<button class="ghost compact filters-toggle${className ? ` ${className}` : ""}"${id ? ` id="${id}"` : ""} data-filters-toggle type="button" aria-expanded="${state.filtersOpen ? "true" : "false"}" aria-controls="filters-panel">Filters${active ? `<span class="dot" aria-label="Filters changed"></span>` : ""}</button>`;
}

function topbarHtml(rows, filters) {
  // Cash flow filters by account and date but has no categories of its own to
  // switch, so it gets the panel without the category block.
  const cards = spendCardsFromRows(rows);
  const showFilters = state.page !== "Statements";
  const active = showFilters && filtersAreActive(cards);
  return `
    <header class="topbar">
      <div class="topbar-row">
        <button class="brand" id="brand-home" type="button">Budget</button>
        ${showFilters ? filtersButtonHtml(active, { id: "filters-toggle" }) : ""}
      </div>
      ${state.mode === "cashflow" ? "" : `<nav class="nav">${navButtons()}</nav>`}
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

/** Category switches: flip one, or put them all back on. */
function bindCategoryToggles() {
  document.querySelectorAll("[data-category-toggle]").forEach((box) => {
    box.onchange = async () => {
      const name = box.dataset.categoryToggle;
      state.categorySwitches = box.checked
        ? enableCategory(state.categorySwitches, name)
        : disableCategory(state.categorySwitches, name);
      await commitCategorySwitches(box.checked ? `${name} counted again` : `Excluding ${name}`);
    };
  });
  document.querySelectorAll("[data-categories-all-on]").forEach((btn) => {
    btn.onclick = async () => {
      state.categorySwitches = allCategoriesOn();
      await commitCategorySwitches("Every category counted");
    };
  });
}

function bindFilterControls(prefix) {  const preset = document.getElementById(`${prefix}preset`);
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
  bindCategoryToggles();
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
    editable: true,
  });
}

/* ---------- decisions ---------- */

/**
 * Every category the sheet offers, plus the one this charge currently has.
 *
 * The current category is added even when it is not in the display list, so a
 * charge whose category the visitor renamed, or one the data invented, still
 * shows as selected rather than appearing to have no category at all.
 */
function categoriesForSheet(current) {
  return sheetCategoryList({
    rows: state.parsedRows,
    decisions: state.decisions,
    current,
  });
}

/** The categories switched off right now. */
function categoriesOff() {
  return disabledCategories(state.categorySwitches);
}

function rowById(txId) {
  return state.parsedRows.find((row) => row.tx_id === txId) || null;
}

/** Persist, then re-render. Every decision goes through here. */
async function commitDecisions(next, message, undo = null) {
  state.decisions = normalizeDecisions(next).decisions;
  state.toast = message || "";
  state.undo = undo;
  const saved = await saveDecisions(state.decisions);
  state.decisionsError = saved.status === "error" ? saved.message || "" : "";
  render();
}

/**
 * Save the category switches.
 *
 * They live inside the decisions record so they travel with the backup file
 * and survive a reload, but they are not a change to a charge, so the toast is
 * the only feedback and nothing joins the "Your changes" list.
 *
 * A switch is only worth storing while the category it names is still offered.
 * The list is rebuilt here rather than read from the panel, because a category
 * can be removed from under a switch — the last charge filed under it deleted,
 * a rename undone — and a stored entry for a name nothing shows would keep
 * counting as a change the visitor cannot find.
 */
async function commitCategorySwitches(message) {
  const names = displayCategories();
  const next = normalizeDecisions({
    ...state.decisions,
    categories: pruneSwitches(state.categorySwitches, names),
  }).decisions;
  state.decisions = next;
  state.categorySwitches = normalizeSwitches(next.categories);
  state.toast = message || "";
  state.undo = null;
  const saved = await saveDecisions(state.decisions);
  state.decisionsError = saved.status === "error" ? saved.message || "" : "";
  render();
}

/** The charge list behind the "N not spending" counter. */
function hiddenEntries() {
  const rows = state.parsedRows;
  const byId = new Map(rows.map((row) => [row.tx_id, row]));
  const charges = [];
  for (const [id, value] of Object.entries(state.decisions.tx || {})) {
    if (!value.hidden) continue;
    const row = byId.get(id);
    charges.push({
      kind: "charge",
      decisionKind: "tx",
      key: id,
      label: row ? `${row.description}` : value.snapshot?.description || "A charge no longer in your files",
      detail: row
        ? `${formatTxDate(row.transaction_date)} · ${row.card} · ${moneyExact(row.amount)}`
        : `${value.snapshot?.date || ""} · ${value.snapshot?.amount ? `$${value.snapshot.amount}` : ""}`,
    });
  }
  for (const [key, value] of Object.entries(state.decisions.merchant || {})) {
    if (!value.hidden) continue;
    const count = rows.filter((row) => merchantKey(row.description) === key).length;
    charges.push({
      kind: "merchant",
      decisionKind: "merchant",
      key,
      label: merchantName(key),
      detail: `Every charge from this merchant${count ? ` · ${count} in your files` : ""}`,
    });
  }
  return { entries: charges, hiddenCategories: [] };
}

function hiddenCount() {
  const rows = state.parsedRows;
  let count = 0;
  for (const [id, value] of Object.entries(state.decisions.tx || {})) {
    if (value.hidden && rows.some((row) => row.tx_id === id)) count += 1;
  }
  for (const [key, value] of Object.entries(state.decisions.merchant || {})) {
    if (!value.hidden) continue;
    count += rows.filter(
      (row) => merchantKey(row.description) === key && !state.decisions.tx[row.tx_id]?.hidden,
    ).length;
  }
  return count;
}

/** How many charges a merchant-wide line would cover, for the sheet's caption. */
function merchantRowCount(description) {
  const key = merchantKey(description);
  return state.parsedRows.filter((row) => merchantKey(row.description) === key).length;
}

function openSheet(txId, { scopeToMerchant = false } = {}) {
  const row = rowById(txId);
  if (!row) return;
  const decision = decisionFor(state.decisions, row);
  // Opening a charge from a list that is itself a sheet — the hidden list, the
  // card-payment review — has to close that sheet, or the render would show the
  // list again.
  state.hiddenOpen = false;
  state.changesOpen = false;
  state.flowReviewOpen = false;
  state.seriesSheet = null;
  state.sheet = txId;
  // The repeating payment this charge belongs to, if any. A merchant-wide
  // answer and a series answer are different promises, so opening a charge that
  // belongs to a series starts on the series: "every charge from Venmo" is
  // almost never what the visitor means.
  const series = seriesForRow(state.series, row);
  state.sheetDraft = {
    // Start from the category the charge is shown under, so the list opens with
    // its current category selected rather than nothing chosen.
    picked: decision.category
      ? renameCategory(state.decisions, decision.category)
      : shownCategoryFor(row),
    hidden: decision.hidden,
    note: decision.note || "",
    // The visitor's own flow answer, if any. It is the draft's starting point,
    // so saving without touching the flow keeps the answer rather than clearing
    // it.
    flow: decision.flow || "",
    // A repayment's target, so re-opening a charge shows what it pays back.
    repaymentFor: decision.repaymentFor || "",
    // A merchant row's action opens the sheet already scoped to the merchant.
    // A series rule outranks it, so the two are never both ticked.
    //
    // The series box is ticked only when a series rule is what is filing this
    // charge now. Ticking it on every charge that happens to belong to a series
    // would save a rule the visitor never asked for, and a rule outlives the
    // charge it was made on.
    scopeToMerchant: !series && (scopeToMerchant || decision.fromMerchant),
    scopeToSeries: Boolean(series) && (decision.fromSeries || decision.fromSeriesFlow),
    seriesId: series?.id || "",
    newCategory: "",
  };
  render();
}

function closeSheet() {
  state.sheet = null;
  state.sheetDraft = null;
  state.hiddenOpen = false;
  state.changesOpen = false;
  state.flowReviewOpen = false;
  state.seriesSheet = null;
  render();
}

/** The series a sheet draft is about, if any. */
function draftSeries(draft) {
  if (!draft?.seriesId) return null;
  return state.series.find((entry) => entry.id === draft.seriesId) || null;
}

/** Apply the sheet's draft. */
async function applySheet() {
  const row = rowById(state.sheet);
  const draft = state.sheetDraft;
  if (!row || !draft) return;
  const picked = draft.picked === "No category" ? "" : draft.picked;
  const before = state.decisions;
  const series = draftSeries(draft);
  let next = state.decisions;
  const incoming = Number(row.amount) < 0 || String(row.direction || "") === "in";
  const repaying = draft.flow === "repayment" && String(draft.repaymentFor || "").trim();

  // A category the visitor typed in the sheet is a category of their own: it is
  // kept by name, so it is still offered (and still switchable) after a reload
  // or a re-upload, not just on the charge it was filed on.
  if (picked) next = addCategory(next, picked);

  if (draft.scopeToSeries && series) {
    // The repeating payment is the promise: one payee, one amount, one day of
    // the month. This charge's own answer is dropped so the rule is what it
    // follows, rather than a one-off saved a moment ago quietly shadowing the
    // rule the visitor just chose.
    //
    // A merchant-wide rule is deliberately left alone. The series outranks it
    // for this payment, and the other charges from the same payee — the Venmo
    // sends that are not the rent — keep whatever answer they already had.
    next = setTransactionDecision(next, row, { category: "", hidden: false });
    if (series.direction === "in") {
      // Money coming back is not filed under a category of its own: it comes
      // off the bill it pays for. The series carries the flow so next month's
      // arrives already answered.
      next = setSeriesDecision(next, series, {
        category: "",
        flow: repaying ? "repayment" : draft.flow || "",
        repaymentFor: repaying ? draft.repaymentFor : "",
        hidden: draft.hidden,
      });
    } else {
      next = setSeriesDecision(next, series, { category: picked, hidden: draft.hidden });
    }
  } else if (draft.scopeToMerchant) {
    next = setMerchantDecision(next, row.description, { category: picked, hidden: draft.hidden });
    // A merchant-wide answer replaces any one-off that would shadow it.
    if (next.tx?.[row.tx_id]) {
      next = setTransactionDecision(next, row, {
        category: next.tx[row.tx_id].category,
        hidden: next.tx[row.tx_id].hidden,
      });
    }
  } else {
    next = setTransactionDecision(next, row, { category: picked, hidden: draft.hidden });
  }
  // A flow is per charge, so it is never part of the merchant-wide answer.
  // The repayment target goes in the same write as the flow: a repayment with no
  // target is not an answer, so writing them in two steps would drop the flow
  // between the two calls.
  next = setTransactionDecision(next, row, {
    flow: draft.flow || "",
    ...(draft.flow === "repayment" ? { repaymentFor: draft.repaymentFor || "" } : {}),
  });
  next = setTransactionDecision(next, row, { note: draft.note });

  const flow = String(draft.flow || "");
  const scope = draft.scopeToSeries && series
    ? seriesLine(series)
    : draft.scopeToMerchant
      ? `every charge from ${merchantName(row.description)}`
      : "1 charge";
  const what = draft.hidden
    ? `Hid ${row.description} from totals`
    : flow === TRANSFER
      ? `Marked ${row.description} a transfer`
      : flow === INCOME
        ? `Marked ${row.description} income`
        : flow === INVESTING
          ? `Marked ${row.description} investing`
          : flow === "repayment"
            ? repaying
              ? draft.scopeToSeries && series
                ? `${seriesRuleLabel(series)} is a repayment for ${draft.repaymentFor} from now on`
                : `Marked ${row.description} a repayment for ${draft.repaymentFor}`
              : "Pick what this repayment pays back"
            : picked
              ? `Set ${scope} to ${picked}`
              : draft.note
                ? "Saved a note"
                : `Updated ${row.description}`;
  state.sheet = null;
  state.sheetDraft = null;
  await commitDecisions(next, what, before);
}

async function toggleHidden(row) {
  const before = state.decisions;
  const decision = decisionFor(state.decisions, row);
  const next = setTransactionDecision(state.decisions, row, { hidden: !decision.hidden });
  await commitDecisions(
    next,
    decision.hidden ? `Counted ${row.description} again` : `Hid ${row.description} from totals`,
    before,
  );
}

async function restoreDecision(kind, key) {
  const before = state.decisions;
  await commitDecisions(removeDecision(state.decisions, kind, key), "Counted again", before);
}

/**
 * File one repeating payment under a category.
 *
 * The rule is the series' own numbers, so it covers the charges already in the
 * statements and next month's before there are three of them to detect
 * anything from. Tapping a different category replaces the rule rather than
 * stacking a second one on the same payment.
 */
async function fileSeries(series, category) {
  const before = state.decisions;
  const picked = category === "No category" ? "" : category;
  const next = setSeriesDecision(state.decisions, series, { category: picked, hidden: false });
  state.seriesSheet = null;
  await commitDecisions(
    next,
    picked ? `Filed ${seriesRuleLabel(series)} as ${picked}` : `${seriesRuleLabel(series)} is not filed`,
    before,
  );
}

/**
 * File a repeating payment as money someone pays back.
 *
 * The rule carries the flow and what it pays back, so next month's charge
 * arrives already answered — and answered as a reduction of the bill rather
 * than as income, which is the difference the visitor asked for.
 */
async function fileRepaymentSeries(series, category) {
  const target = String(category || "").trim();
  if (!target) return;
  const before = state.decisions;
  const next = setSeriesDecision(state.decisions, series, {
    category: "",
    flow: "repayment",
    repaymentFor: target,
    hidden: false,
  });
  state.seriesSheet = null;
  await commitDecisions(
    next,
    `${seriesRuleLabel(series)} is a repayment for ${target} from now on`,
    before,
  );
}

async function renameCategoryTo(from, to) {
  const before = state.decisions;
  const next = setCategoryRename(state.decisions, from, to);
  // The switches are stored by display name, so a rename has to move the
  // visitor's answer with the name; otherwise "Household" arrives switched on
  // and "Merchandise" is left off for a category nothing shows any more.
  state.categorySwitches = pruneSwitches(
    renameInSwitches(state.categorySwitches, from, to || from),
    categoryList({ rows: state.parsedRows, decisions: next }),
  );
  const saved = normalizeDecisions({ ...next, categories: state.categorySwitches }).decisions;
  await commitDecisions(saved, to ? `${from} is now called ${to}` : `${from} is back to its own name`, before);
}

/** Add a category of the visitor's own from the "Your changes" list. */
async function createCategory(name) {
  const label = String(name || "").trim();
  if (!label) return;
  const before = state.decisions;
  await commitDecisions(addCategory(state.decisions, label), `${label} added`, before);
}

function downloadDecisions() {
  const payload = exportDecisions(state.decisions);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "budget-changes.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function loadDecisionsFile(file) {
  if (!file) return;
  const text = await file.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    state.decisionsError = "That file isn't a changes file. Pick the budget-changes.json you downloaded.";
    render();
    return;
  }
  const result = importDecisions(parsed);
  if (!result.ok) {
    state.decisionsError = "That file isn't a changes file. Pick the budget-changes.json you downloaded.";
    render();
    return;
  }
  // A backup file carries the category switches with the rest of the changes.
  state.categorySwitches = normalizeSwitches(result.decisions.categories);
  await commitDecisions(result.decisions, "Changes loaded");
}

/**
 * The Spend analyzer block: month selector → selected-month summary → Breakdown.
 * Tapping the summary or a breakdown row expands the matching transactions.
 */
/** Back to the first page of a transaction list, when the list changes. */
function resetTxPaging() {
  state.txShown = TX_PAGE_SIZE;
  state.txSort = "date";
}

function analyzerSection(loaded, filters) {
  const model = buildSpendAnalyzerModel({
    rows: loaded,
    month: state.analyzerMonth,
    tab: state.analyzerTab,
    year: state.analyzerYear,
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
        onMerchant(name) {
          // Open the sheet on one of this merchant's charges, already scoped to
          // the whole merchant, so the ticked line reads "every charge".
          const charges = loaded.filter((row) => row.description === name);
          const target = charges.find((row) => row.tx_id) || null;
          if (!target) return;
          openSheet(target.tx_id, { scopeToMerchant: true });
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
      decisions: state.decisions,
      disabled: categoriesOff(),
      flows: state.flows,
    });
    if (trimsEdgeMonths(filters)) loaded = dropEdgeCats(loaded);
  } catch (err) {
    return { html: `<div class="warn">${escapeHtml(err.message)}</div>` };
  }
  if (!loaded.length) return { html: `<div class="warn">No transactions match these filters.</div>` };
  // One-offs exists whether or not any charge uses it, so it is always offered
  // and always has its own series.
  const always = normalize ? [...CORE_CATEGORIES, ONE_OFFS] : [];
  const [categories, totals, months, monthly] = aggregate(loaded, { always });
  const nCats = Math.max(categories.length, 1);
  if (state.catTopN > nCats) state.catTopN = nCats;
  const [named, remainder, otherDetail] = categoriesRolledIntoOther(categories, totals, state.catTopN, always);
  const otherTotal = otherDetail.reduce((sum, r) => sum + Number(r.total), 0);
  const model = buildCategoryChartModel(categories, totals, months, monthly, {
    topN: state.catTopN,
    always,
    decisions: state.decisions,
  });
  const analyzer = analyzerSection(loaded, filters);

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
      decisions: state.decisions,
      disabled: categoriesOff(),
      flows: state.flows,
    });
    if (trimsEdgeMonths(filters)) loaded = dropEdgeCats(loaded);
  } catch (err) {
    return { html: `<div class="warn">${escapeHtml(err.message)}</div>` };
  }
  if (!loaded.length) return { html: `<div class="warn">No transactions match these filters.</div>` };
  // One-offs exists whether or not any charge uses it, so it is always offered
  // and always has its own series.
  const always = normalize ? [...CORE_CATEGORIES, ONE_OFFS] : [];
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
    decisions: state.decisions,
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

/**
 * The Cash flow page: money in against money out, month by month.
 *
 * Its own page rather than a tab, because it answers a different question from
 * the other three and shares none of their charts. The filters it respects are
 * the ones that change what a month contains — the date range, the accounts,
 * the switched-off categories — and it says so in one line rather than in
 * jargon.
 */
function cashFlowPage(rows, filters) {
  if (!hasBankAccount(rows)) {
    return { html: cashEmptyStateHtml(), bind() { bindCashFlowEmpty(); } };
  }
  const accounts = filters.cardSet ? [...filters.cardSet] : null;
  const isOff = (category) => disabledCategories(state.categorySwitches).has(category);
  const model = buildCashFlowModel({
    rows,
    flows: state.flows,
    dateRange: filters.dateRange,
    accounts,
    isOff,
    categoryFor: shownCategoryFor,
    month: state.cfMonth,
    // The Investing switch, turned on, counts money moved into a brokerage as
    // money spent — the same choice it makes in the spending charts.
    investingInSpending: !isOff(INVESTING_CATEGORY),
  });
  if (!model.monthCount) {
    return {
      html: `<div class="warn">No money in or out in this range. Try a wider date range.</div>`,
      bind() {},
    };
  }
  // A selected month that no longer has data is cleared, so a date-range change
  // cannot leave the detail showing a month the chart no longer has.
  if (state.cfMonth && !model.selected) state.cfMonth = null;

  const detail = model.selectedDetail;
  let detailHtml = "";
  if (detail) {
    const open = state.cfGroup;
    const group = open
      ? [...detail.inSources, ...detail.outCategories, ...detail.investedGroups].find(
          (entry) => entry.name === open,
        )
      : null;
    // Income and investing groups read by description; a spending group reads by
    // category, which is the word its charges are filed under.
    const byDescription = Boolean(group) && (detail.inSources.includes(group) || detail.investedGroups.includes(group));
    const groupRows = group
      ? detail.rows.filter((row) => (byDescription ? row.description === group.name : shownCategoryFor(row) === group.name))
      : [];
    detailHtml = monthDetailHtml({
      detail,
      openGroup: group ? group.name : null,
      openHtml: group
        ? analyzerTxList(groupRows, "", "cf-group-tx-list", { showCategory: true })
        : "",
    });
  }

  const balances = bankBalances({
    rows,
    dateRange: filters.dateRange,
    accounts,
  });
  // The four tiles carry the year's numbers, so the card says them once. No
  // subtitle repeating them in a sentence, and one line under the chart rather
  // than two.
  const html = `
    <div class="cf-summary-card">
      <div class="cf-head">
        <h2>Cash flow</h2>
        ${cashRangeCaption(filters)}
      </div>
      ${cashSummaryHtml(model)}
      <div id="cf-chart-root">${""}</div>
      <p class="caption cf-hint">Tap a month to see where its money came from and went.</p>
    </div>
    ${detailHtml}
    ${balanceChartHtml(balances)}
  `;

  return {
    html,
    charts: { model, balances },
    bind() {
      // The chart is drawn into its host first, so the month buttons exist by
      // the time they are wired up. Drawing it after the wiring left every
      // button unresponsive: the handlers were attached to nodes that had not
      // been created yet.
      const root = document.getElementById("cf-chart-root");
      if (root) root.innerHTML = cashChartHtml(model);
      const balanceHost = document.getElementById("cf-balance-chart");
      if (balanceHost) mountBalanceChart(balanceHost, balances);

      document.querySelectorAll("[data-cf-month]").forEach((btn) => {
        btn.onclick = () => {
          state.cfMonth = state.cfMonth === btn.dataset.cfMonth ? null : btn.dataset.cfMonth;
          state.cfGroup = null;
          resetTxPaging();
          render();
        };
      });
      document.querySelectorAll("[data-cf-month-close]").forEach((btn) => {
        btn.onclick = () => {
          state.cfMonth = null;
          state.cfGroup = null;
          render();
        };
      });
      document.querySelectorAll("[data-cf-group]").forEach((btn) => {
        btn.onclick = () => {
          const name = btn.dataset.cfGroup;
          state.cfGroup = state.cfGroup === name ? null : name;
          resetTxPaging();
          render();
        };
      });
    },
  };
}

/**
 * The date range, and only when nothing else on the page says it.
 *
 * A spending page shows its range in the caption under the heading; cash flow
 * has no such caption, so it names its own range — and says nothing when the
 * range is "all time", because then there is nothing to narrow.
 */
function cashRangeCaption(filters) {
  const range = rangeCaption(filters.dateRange);
  if (!range || range === "all time") return "";
  return `<p class="caption cf-range">${escapeHtml(range)}</p>`;
}

/** The empty state's one action: take me to the place I add a statement. */
function bindCashFlowEmpty() {
  const go = document.querySelector("[data-go-statements]");
  if (go) {
    go.onclick = () => {
      state.page = "Statements";
      render();
      window.scrollTo(0, 0);
    };
  }
}

function cardPage(rows, filters) {
  if (noCardsSelected(filters)) return { html: `<div class="warn">No transactions match these filters.</div>` };
  try {
    let [months, cardNames, data] = loadMonthlyByCard({
      rows,
      cards: filters.cardSet,
      dateRange: filters.dateRange,
      dropVenmoPaybacks: false,
      decisions: state.decisions,
      disabled: categoriesOff(),
      flows: state.flows,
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
      cardSpendTransactions(rows, {
        cards: filters.cardSet,
        dateRange: filters.dateRange,
        decisions: state.decisions,
        disabled: categoriesOff(),
        flows: state.flows,
      }),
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
  // The spending views are filtered by the accounts that actually have spending
  // in them; a bank account joins that list in a later step. The selection
  // itself still tracks every account, so the coverage timeline on Statements
  // can draw the bank account's own row.
  const spendCards = spendCardsFromRows(rows);
  syncSelectedCards(cardsFromRows(rows));
  const dateRange = currentRange();
  const filters = {
    rows,
    cardSet: selectedCardSet(spendCards),
    dateRange,
    ranged: dateRange.start != null || dateRange.end != null,
  };

  let main = "";
  let page = null;
  if (state.page === "Statements") {
    main = renderStatements();
  } else if (state.mode === "cashflow") {
    // Cash flow is its own view, not a fourth tab: it answers a different
    // question and shares none of the spending charts. The switch at the top is
    // how you get here, and the tabs below still work for the spending views.
    page = cashFlowPage(rows, filters);
    main = `
      ${sampleBannerHtml()}
      ${modeSwitchHtml()}
      ${page.html}
    `;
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
      ${modeSwitchHtml()}
      <div class="page-head">
        <div>
          <h1>${state.page}</h1>
          <p class="caption filter-caption">${escapeHtml(transactionCaption(rows, filters))}</p>
        </div>
        <div class="head-actions">
          ${filtersButtonHtml(filtersAreActive(spendCardsFromRows(rows)), { className: "page-filters-btn" })}
          <button class="secondary compact" id="add-statements-btn" type="button" aria-expanded="${state.addOpen ? "true" : "false"}"><span class="label-full">Add statements</span><span class="label-short">Add</span></button>
        </div>
      </div>
      ${flowNoticeHtml({ model: state.flows, open: state.flowReviewOpen })}
      ${repeatingSectionHtml()}
      ${decisionChipsHtml()}
      <div class="add-drawer ${state.addOpen ? "" : "hidden"}" id="add-drawer">
        ${uploadControls("add-more")}
      </div>
    `;
    if (state.page === "Cards") page = cardPage(rows, filters);
    else if (state.page === "Category") page = categoryPage(rows, filters);
    else page = averagesPage(rows, filters);
    main += page.html;
  }

  app.innerHTML = `<div class="layout">${topbarHtml(rows, filters)}${sidebarHtml()}<main class="main">${main}<p class="quiet-link app-foot">${PRIVACY_LINK}</p></main></div><div id="overlay-root"></div>`;
  bindSidebar(rows);
  bindFlowNotice();
  bindModeSwitch();
  bindRepeating();
  if (state.page === "Statements") {
    bindUpload("add-statements", async () => render());
    mountCoverage(document.getElementById("coverage-chart"), state.coverage);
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
    document.querySelectorAll("[data-account-kind]").forEach((btn) => {
      btn.onclick = async () => {
        await setAccountKind(btn.dataset.kindFile, btn.dataset.accountKind);
        render();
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
    const showHidden = document.getElementById("show-hidden");
    if (showHidden) {
      showHidden.onclick = () => {
        state.hiddenOpen = true;
        state.toast = "";
        render();
      };
    }
    const showChanges = document.getElementById("show-changes");
    if (showChanges) {
      showChanges.onclick = () => {
        state.changesOpen = true;
        state.toast = "";
        render();
      };
    }
    document.querySelectorAll("[data-open-category-filter]").forEach((btn) => {
      btn.onclick = () => {
        state.filtersOpen = true;
        render();
        // Land on the Categories section rather than the top of the panel.
        const section = document.querySelector(".cat-toggle-head");
        if (section) section.scrollIntoView({ block: "nearest" });
      };
    });
    const fix = document.getElementById("fix-files");
    if (fix) fix.onclick = () => { state.page = "Statements"; render(); };
    const advanced = document.querySelector("details.advanced");
    if (advanced) {
      advanced.ontoggle = () => {
        state.showAdvanced = advanced.open;
      };
    }
  }
  // A page's own bindings run whatever the mode: cash flow has its month
  // drill-down and its balance lines, and the spending pages have theirs.
  if (page?.bind) page.bind();
  if (page?.charts && state.mode !== "cashflow") mountCharts(page.charts);
  else lastCharts = null;
  mountOverlays(rows);
}

/* ---------- overlays: sheet, lists, toast ---------- */

/**
 * Spending / Cash flow, at the top of the app.
 *
 * Two words, no jargon: spending is where the money goes, cash flow is whether
 * any of it stayed. The choice is remembered, because a visitor who wants cash
 * flow wants it every time.
 */
function modeSwitchHtml() {
  const option = (value, label, hint) => `
    <button type="button" class="mode-btn${state.mode === value ? " on" : ""}" data-mode="${value}" aria-pressed="${state.mode === value ? "true" : "false"}">
      <span class="mode-label">${escapeHtml(label)}</span>
      <span class="mode-hint">${escapeHtml(hint)}</span>
    </button>`;
  return `
    <div class="mode-switch" role="group" aria-label="View">
      ${option("spending", "Spending", "Where your money goes")}
      ${option("cashflow", "Cash flow", "What came in and what stayed")}
    </div>`;
}

/** The two counters under the heading: what is hidden, and what was changed. */
function decisionChipsHtml() {
  const hidden = hiddenCount();
  const changed = countDecisions(state.decisions);
  const excluding = excludedLine(categoriesOff());
  const line = excluding
    ? `<button type="button" class="excluded-line" data-open-category-filter>${escapeHtml(excluding)} <span aria-hidden="true">›</span></button>`
    : "";
  if (!hidden && !changed && !line) {
    return `<p class="caption decide-hint">Tap <span class="kbd">⋯</span> on any charge to change its category, or to keep it out of your totals.</p>`;
  }
  return `
    <div class="decide-chips">
      ${
        hidden
          ? `<button type="button" class="chip" id="show-hidden"><b>${hidden}</b> not spending</button>`
          : ""
      }
      ${
        changed
          ? `<button type="button" class="chip" id="show-changes"><b>${changed}</b> ${changed === 1 ? "change" : "changes"}</button>`
          : ""
      }
      ${line}
      ${state.decisionsError ? `<span class="chip-warn">${escapeHtml(state.decisionsError)}</span>` : ""}
    </div>`;
}

/**
 * The "Repeating payments" list, under the counters.
 *
 * It sits beside the filters and the changes because it is the same kind of
 * thing: a short list of the payments that come back, where tapping one files
 * it. Nothing here is a total, and nothing is applied until it is tapped.
 */
function repeatingSectionHtml() {
  // Every bill, plus the money coming in that looks like a repayment. A
  // paycheque is repeating and is not something to file, so it is left out.
  const shown = listSeries(state.series, state.decisions);
  if (!shown.length) return "";
  return repeatingListHtml({
    series: shown,
    decisions: state.decisions,
    open: state.seriesOpen,
    suggestions: state.suggestions,
  });
}

/**
 * The list lives on the page rather than in the overlay, so its two taps are
 * bound here as well as in bindOverlays(). One fold-out, and one payment.
 */
function bindRepeating() {
  document.querySelectorAll("[data-repeating-toggle]").forEach((el) => {
    el.onclick = () => {
      state.seriesOpen = !state.seriesOpen;
      render();
    };
  });
  document.querySelectorAll("[data-series-open]").forEach((el) => {
    el.onclick = () => {
      state.seriesSheet = el.dataset.seriesOpen;
      state.seriesOpen = true;
      state.toast = "";
      render();
    };
  });
}

/**
 * The sheet for one repeating payment, opened from the list.
 *
 * The same category list as the charge sheet and the same wording, because it
 * is the same decision; what differs is the sentence under the title, which
 * says what will be filed. A series that already has a rule opens on its
 * category with a way to take it back, so nothing is a one-way door.
 */
function seriesSheetHtml() {
  const series = state.series.find((entry) => entry.id === state.seriesSheet);
  if (!series) return "";
  const ruleId = savedRuleId(state.decisions, series);
  const rule = ruleId ? state.decisions.series[ruleId] : null;
  const current = rule?.category ? renameCategory(state.decisions, rule.category) : "";
  const repays = rule?.flow === "repayment" ? rule.repaymentFor || "" : "";
  const categories = categoriesForSheet(current);
  const incoming = series.direction === "in";
  const suggestion = (state.suggestions || []).find((entry) => entry.series.id === series.id);
  // An incoming series is money back. Filing it as a category would be wrong —
  // it is not spending — so the sheet offers what it repays instead, and says
  // so when the amounts suggest an answer.
  return `
  <div class="sheet-backdrop" data-sheet-close></div>
  <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="series-title">
    <div class="sheet-grip" aria-hidden="true"></div>
    <div class="sheet-head">
      <div class="sheet-who">
        <h3 id="series-title">${escapeHtml(incoming && series.counterparty ? `${series.payee} from ${series.counterparty}` : series.payee)}</h3>
        <p class="sheet-sub">${escapeHtml(seriesWhen(series))}</p>
      </div>
      <span class="sheet-amount">${escapeHtml(money(series.amount))}</span>
    </div>
    <p class="caption">${
      incoming
        ? `This is money coming in every month, not every charge from ${escapeHtml(
            series.payee,
          )}. If someone is paying you back, say what for and it comes off that instead of counting as income.`
        : `This is one repeating payment, not every charge from ${escapeHtml(
            series.payee,
          )}. Filing it also files next month's, and the ones after.`
    }</p>
    ${
      suggestion && !repays
        ? `<p class="caption sheet-suggestion">Looks like ${escapeHtml(
            shareLabel(suggestion.share),
          )} of ${escapeHtml(suggestion.bill.payee)}. <button type="button" class="ghost compact" data-series-suggest="${escapeHtml(
            suggestion.bill.payee,
          )}">Use that</button></p>`
        : ""
    }

    <p class="section-label">${incoming ? "What it pays back" : "Category"}</p>
    <div class="cat-list" role="listbox" aria-label="${incoming ? "What this repayment pays back" : "Category"}">
      ${categories
        .map(
          (name, index) => `
        <button type="button" class="cat-opt${(incoming ? name === repays : name === current) ? " current" : ""}" data-${
          incoming ? "pick-series-repayment" : "pick-series-category"
        }="${escapeHtml(name)}" role="option" aria-selected="${(incoming ? name === repays : name === current) ? "true" : "false"}">
          <span class="cat-opt-name"><span class="sheet-swatch" style="background:${escapeHtml(
            colorForCategory(state.decisions, name, index),
          )}"></span><span class="cat-opt-label">${escapeHtml(name)}</span></span>
          <span class="cat-now">now</span>
          <span class="cat-tick" aria-hidden="true">✓</span>
        </button>`,
        )
        .join("")}
    </div>

    <div class="sheet-actions">
      ${
        rule
          ? `<button type="button" class="ghost compact" data-series-clear="${escapeHtml(ruleId)}">${
              rule.hidden ? "Count it again" : "Stop filing this payment"
            }</button>`
          : ""
      }
      <button type="button" class="primary" data-sheet-close>Done</button>
    </div>
  </section>`;
}

function sheetHtml() {
  if (state.flowReviewOpen) {
    return flowReviewHtml({ model: state.flows });
  }
  if (state.hiddenOpen) {
    const { entries, hiddenCategories } = hiddenEntries();
    return hiddenListHtml({ entries, hiddenCategories, decisions: state.decisions });
  }
  if (state.changesOpen) {
    return changesListHtml({
      rows: listDecisions(state.decisions),
      categories: categoriesForSheet(""),
      decisions: state.decisions,
    });
  }
  if (state.seriesSheet) {
    return seriesSheetHtml();
  }
  if (state.sheet) {
    const row = rowById(state.sheet);
    if (!row) return "";
    const decision = decisionFor(state.decisions, row);
    const draft = state.sheetDraft || {};
    // The category the charge is shown under, through the same resolver the
    // charts and the switches use. A bank label of "Insurance-..." reads as
    // Insurance, and a row the detection read as money invested reads as
    // Investing, so the chip marked "now" is the one the charts count.
    const assigned = decision.category
      ? renameCategory(state.decisions, decision.category)
      : shownCategoryFor(row) || "No category";
    const importedFlow = flowForRow(state.flows, row);
    return editSheetHtml({
      row: { ...row, picked: draft.picked || "" },
      categories: categoriesForSheet(assigned),
      decisions: state.decisions,
      current: assigned,
      hidden: Boolean(draft.hidden),
      note: draft.note,
      merchantCount: merchantRowCount(row.description),
      scopeToMerchant: Boolean(draft.scopeToMerchant),
      flow: importedFlow ? importedFlow.kind : "",
      // The draft, not the saved answer: a tap on "This is investing" has to
      // show as chosen before Done is pressed, or the sheet reads as though the
      // tap did nothing.
      decidedFlow: "flow" in draft ? draft.flow || "" : decision.flow || "",
      // A repayment is only offered on money coming in: a charge cannot be
      // someone paying you back.
      incoming: Number(row.amount) < 0 || String(row.direction || "") === "in",
      repaymentFor: "repaymentFor" in draft ? draft.repaymentFor || "" : decision.repaymentFor || "",
      // The repeating payment this charge belongs to. A one-off edit wins over
      // its rule, so the sheet says which one is in force.
      series: draftSeries(draft),
      scopeToSeries: Boolean(draft.scopeToSeries),
      seriesRule: seriesRuleFor(state.decisions, row),
    });
  }
  return "";
}

function mountOverlays(rows) {
  const host = document.getElementById("overlay-root");
  if (!host) return;
  // A toast belongs to the page, not to a sheet: showing it over an open sheet
  // would cover the sheet's own buttons.
  const sheetOpen = Boolean(
    state.sheet || state.hiddenOpen || state.changesOpen || state.flowReviewOpen || state.seriesSheet,
  );
  const toast = sheetOpen ? "" : toastHtml(state.toast);
  host.innerHTML = `${sheetHtml()}${toast}`;
  bindOverlays(rows);
}

/**
 * The Spending / Cash flow switch.
 *
 * Switching is a setting, not a change to the statements, so it is saved the
 * same way the category switches are: inside the decisions record, which means
 * it survives a reload and travels with the backup. Nothing about the
 * statements is touched.
 */
function bindModeSwitch() {
  document.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.onclick = async () => {
      const next = btn.dataset.mode === "cashflow" ? "cashflow" : "spending";
      if (state.mode === next) return;
      state.mode = next;
      // The two views group by different things, so a drill-down open in one
      // would be meaningless in the other.
      state.cfMonth = null;
      state.cfGroup = null;
      state.filtersOpen = false;
      // Statements is the file list, not a view of the money, so a switch made
      // there lands on the view that was asked for rather than staying put.
      if (state.page === "Statements") state.page = "Category";
      resetDrillState(state);
      await saveViewPreference(next);
      render();
      window.scrollTo(0, 0);
    };
  });
}

async function saveViewPreference(view) {
  const next = normalizeDecisions({ ...state.decisions, view: DECIDABLE_VIEWS.includes(view) ? view : "" }).decisions;
  state.decisions = next;
  const saved = await saveDecisions(state.decisions);
  state.decisionsError = saved.status === "error" ? saved.message || "" : "";
}

/** The notice opens the review list; it is on every page that shows totals. */
function bindFlowNotice() {
  document.querySelectorAll("[data-flow-review]").forEach((btn) => {
    btn.onclick = () => {
      state.flowReviewOpen = true;
      state.toast = "";
      render();
    };
  });
}

function bindOverlays(rows) {
  const host = document.getElementById("overlay-root");
  if (!host) return;

  host.querySelectorAll("[data-sheet-close]").forEach((el) => {
    el.onclick = () => closeSheet();
  });
  // Transaction rows appear in the page and in the sheets, so both roots are
  // searched. The whole row opens the sheet; the ⋯ inside it is a visible hint,
  // and its own click is stopped so the row's handler does not fire twice.
  for (const root of [document, host]) {
    root.querySelectorAll("[data-tx-open]").forEach((el) => {
      el.onclick = () => openSheet(el.dataset.txOpen);
      el.onkeydown = (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        openSheet(el.dataset.txOpen);
      };
    });
    root.querySelectorAll("[data-tx-edit]").forEach((el) => {
      el.onclick = (event) => {
        event.stopPropagation();
        openSheet(el.dataset.txEdit);
      };
    });
  }
  host.querySelectorAll("[data-undo]").forEach((el) => {
    el.onclick = async () => {
      if (!state.undo) return;
      const back = state.undo;
      state.undo = null;
      state.toast = "";
      await commitDecisions(back, "Change undone");
    };
  });

  // Edit sheet
  host.querySelectorAll("[data-pick-category]").forEach((el) => {
    el.onclick = () => {
      if (!state.sheetDraft) return;
      state.sheetDraft.picked = el.dataset.pickCategory;
      render();
    };
  });
  const scope = host.querySelector("[data-scope-merchant]");
  if (scope) {
    scope.onchange = () => {
      if (!state.sheetDraft) return;
      state.sheetDraft.scopeToMerchant = scope.checked;
      // The two scopes are different promises, so ticking one unticks the
      // other rather than leaving the visitor to guess which wins.
      if (scope.checked) state.sheetDraft.scopeToSeries = false;
      render();
    };
  }
  const seriesScope = host.querySelector("[data-scope-series]");
  if (seriesScope) {
    seriesScope.onchange = () => {
      if (!state.sheetDraft) return;
      state.sheetDraft.scopeToSeries = seriesScope.checked;
      if (seriesScope.checked) state.sheetDraft.scopeToMerchant = false;
      render();
    };
  }
  // The repeating-payments list: open it, and open one of its payments.
  host.querySelectorAll("[data-repeating-toggle]").forEach((el) => {
    el.onclick = () => {
      state.seriesOpen = !state.seriesOpen;
      render();
    };
  });
  host.querySelectorAll("[data-series-open]").forEach((el) => {
    el.onclick = () => {
      state.seriesSheet = el.dataset.seriesOpen;
      state.seriesOpen = true;
      state.toast = "";
      render();
    };
  });
  host.querySelectorAll("[data-pick-series-category]").forEach((el) => {
    el.onclick = () => {
      const series = state.series.find((entry) => entry.id === state.seriesSheet);
      if (!series) return;
      fileSeries(series, el.dataset.pickSeriesCategory);
    };
  });
  // An incoming series is filed as what it pays back, not as a category: money
  // coming back is not spending, so there is nothing to file it under.
  host.querySelectorAll("[data-pick-series-repayment]").forEach((el) => {
    el.onclick = () => {
      const series = state.series.find((entry) => entry.id === state.seriesSheet);
      if (!series) return;
      fileRepaymentSeries(series, el.dataset.pickSeriesRepayment);
    };
  });
  // "Use that": the suggestion is the answer, but the visitor is the one who
  // says so. It opens the same flow, on the bill the suggestion named.
  host.querySelectorAll("[data-series-suggest]").forEach((el) => {
    el.onclick = () => {
      const series = state.series.find((entry) => entry.id === state.seriesSheet);
      if (!series) return;
      fileRepaymentSeries(series, el.dataset.seriesSuggest);
    };
  });
  host.querySelectorAll("[data-series-clear]").forEach((el) => {
    el.onclick = async () => {
      const before = state.decisions;
      const next = removeDecision(state.decisions, "series", el.dataset.seriesClear);
      state.seriesSheet = null;
      await commitDecisions(next, "That payment is not filed any more", before);
    };
  });
  const note = host.querySelector("[data-note-input]");
  if (note) {
    note.oninput = () => {
      if (state.sheetDraft) state.sheetDraft.note = note.value;
    };
  }
  const toggle = host.querySelector("[data-toggle-hidden]");
  if (toggle) {
    toggle.onclick = () => {
      if (!state.sheetDraft) return;
      state.sheetDraft.hidden = !state.sheetDraft.hidden;
      render();
    };
  }
  // "This is a transfer" / "This is income" / "This is a repayment": the draft's
  // flow, applied with the rest of the sheet so one Done saves the whole answer.
  host.querySelectorAll("[data-pick-flow]").forEach((el) => {
    el.onclick = () => {
      if (!state.sheetDraft) return;
      const picked = el.dataset.pickFlow;
      // Tapping the one already chosen turns it off, back to what the
      // statements say, so the answer is never a one-way door.
      state.sheetDraft.flow = state.sheetDraft.flow === picked ? "" : picked;
      // A repayment with no target is not an answer, so choosing it clears the
      // target and the picker asks. Leaving it clears the target too.
      if (state.sheetDraft.flow !== "repayment") state.sheetDraft.repaymentFor = "";
      render();
    };
  });
  // What a repayment pays back.
  host.querySelectorAll("[data-pick-repayment]").forEach((el) => {
    el.onclick = () => {
      if (!state.sheetDraft) return;
      state.sheetDraft.repaymentFor = el.dataset.pickRepayment;
      render();
    };
  });
  const done = host.querySelector("[data-sheet-done]");
  if (done) done.onclick = () => applySheet();

  // New / renamed categories
  host.querySelectorAll("[data-new-category]").forEach((el) => {
    el.onclick = () => {
      const row = host.querySelector("[data-new-category-row]");
      if (row) row.classList.remove("hidden");
      host.querySelector("[data-new-category-input]")?.focus();
    };
  });
  const newSave = host.querySelector("[data-new-category-save]");
  if (newSave) {
    newSave.onclick = () => {
      const input = host.querySelector("[data-new-category-input]");
      const name = String(input?.value || "").trim();
      if (!name) return;
      if (state.changesOpen) {
        state.changesOpen = false;
        state.sheet = null;
        state.decisionsError = "";
        createCategory(name);
        return;
      }
      if (!state.sheetDraft) return;
      // The name is theirs the moment they type it, so it is kept then rather
      // than only when Done is pressed: a sheet closed without saving still
      // leaves the category they made, and it is in Filters straight away.
      state.decisions = addCategory(state.decisions, name);
      saveDecisions(state.decisions).then((saved) => {
        if (saved.status === "error") state.decisionsError = saved.message || "";
      });
      state.sheetDraft.picked = name;
      render();
    };
  }

  // Hidden list + changes list
  host.querySelectorAll("[data-restore]").forEach((el) => {
    el.onclick = () => restoreDecision(el.dataset.restoreKind, el.dataset.restore);
  });
  host.querySelectorAll("[data-remove-decision]").forEach((el) => {
    el.onclick = () => restoreDecision(el.dataset.removeKind, el.dataset.removeDecision);
  });
  host.querySelectorAll("[data-rename-category]").forEach((el) => {
    el.onclick = () => {
      const row = host.querySelector("[data-rename-row]");
      const input = host.querySelector("[data-rename-input]");
      if (!row || !input) return;
      row.classList.remove("hidden");
      input.value = el.dataset.renameCategory;
      input.dataset.from = el.dataset.renameCategory;
      input.focus();
    };
  });
  const renameSave = host.querySelector("[data-rename-save]");
  if (renameSave) {
    renameSave.onclick = () => {
      const input = host.querySelector("[data-rename-input]");
      const from = input?.dataset.from;
      const to = String(input?.value || "").trim();
      if (!from) return;
      renameCategoryTo(from, to === from ? "" : to);
    };
  }
  const download = host.querySelector("[data-download-decisions]");
  if (download) download.onclick = () => downloadDecisions();
  const restore = host.querySelector("[data-restore-decisions]");
  const restoreInput = host.querySelector("[data-restore-input]");
  if (restore && restoreInput) {
    restore.onclick = () => restoreInput.click();
    restoreInput.onchange = () => loadDecisionsFile(restoreInput.files?.[0]);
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
  if (event.key !== "Escape") return;
  if (state.sheet || state.hiddenOpen || state.changesOpen || state.flowReviewOpen) {
    closeSheet();
    return;
  }
  if (!state.filtersOpen) return;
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

  // Decisions are read before the statements, so the first paint already
  // reflects them and nothing flickers back to the bank's own numbers.
  const saved = await loadDecisions();
  state.decisions = saved.decisions;
  state.categorySwitches = normalizeSwitches(saved.decisions.categories);
  // The view the visitor last used, so a reload opens where they left off.
  state.mode = DECIDABLE_VIEWS.includes(saved.decisions.view) ? saved.decisions.view : "spending";
  if (saved.status === "error") state.decisionsError = saved.message || "";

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
    await relinkOrphaned(rows);
  } else if (memory.status === "rejected") {
    await forgetMemory();
    state.memoryError = BAD_LOAD;
  } else if (memory.status === "unsupported" || memory.status === "error") {
    state.memoryError = UNSUPPORTED;
  }
  render();
}

/**
 * Re-attach decisions whose charge was reworded by the bank.
 *
 * Only an unambiguous date-and-amount match moves; anything else stays
 * orphaned and shows in "Your changes" rather than landing on the wrong
 * charge.
 */
async function relinkOrphaned(rows) {
  const orphans = orphanedTransactions(state.decisions, rows);
  if (!orphans.length) return;
  let next = state.decisions;
  let moved = 0;
  for (const orphan of orphans) {
    const relinked = relinkDecision(next, orphan, rows);
    if (relinked) {
      next = relinked;
      moved += 1;
    }
  }
  if (moved) {
    state.decisions = next;
    await saveDecisions(state.decisions);
  }
}

boot().catch((err) => {
  app.innerHTML = `<div class="wrap"><p class="error">${escapeHtml(err.message || err)}</p></div>`;
});
