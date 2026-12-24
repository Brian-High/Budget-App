/** Static budget dashboard. All parsing and charts run in this browser. */

import {
  cardSetFromSelection,
  filtersAreActive as computeFiltersAreActive,
  matchingSpendRows,
  resolveSelectedCards,
} from "./js/chart_filters.js";
import { decodeCsvBytes } from "./js/csv.js";
import { resolveDateRange, resolvePreset } from "./js/date_ranges.js";
import {
  NONE_LABEL,
  TARGET_FIELDS,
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
import {
  compactTickSpec,
  isCategoryLabel,
  maxTraceValue,
  refineCategoryLabels,
} from "./js/chart_layout.js";
import { plotCategoriesPlotly, plotCategoryAveragesPlotly } from "./js/plotly_categories.js";
import { plotMonthlyPlotly } from "./js/plotly_spending.js";
import {
  BAD_LOAD,
  BAD_SAVE,
  FORGET_FAILED,
  UNSUPPORTED,
  forgetMemory,
  loadMemory,
  saveMemory,
} from "./js/statement_memory.js";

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
const GRID = "rgba(255, 255, 255, 0.08)";

const state = {
  showUpload: false,
  page: "By category",
  files: [],
  maps: {},
  importResult: null,
  memoryError: "",
  revision: 0,
  preset: "all",
  customFrom: `${new Date().getFullYear()}-01-01`,
  customTo: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`,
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
  filtersOpen: false,
  addOpen: false,
  cardBarMode: "auto",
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

function mergeStatementFiles(previous, incoming) {
  const incomingByName = Object.fromEntries(incoming.map((row) => [row.name, row]));
  const merged = [];
  const seen = new Set();
  for (const row of previous) {
    merged.push(incomingByName[row.name] || row);
    seen.add(row.name);
  }
  for (const row of incoming) {
    if (!seen.has(row.name)) {
      merged.push(row);
      seen.add(row.name);
    }
  }
  return merged;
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
  return resolvePreset(state.preset);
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
  if (visible.length === rows.length && selected.length === cardsFromRows(rows).length && !filters.ranged && !state.keepPartial) {
    return `${visible.length.toLocaleString()} ${noun} · cards: ${cardLabel}`;
  }
  return `${visible.length.toLocaleString()} of ${rows.length.toLocaleString()} ${noun} · cards: ${cardLabel}`;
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
  const merged = mergeStatementFiles(previous, records);
  const changed =
    merged.length !== previous.length ||
    merged.some((row, i) => row.name !== previous[i]?.name || row.data !== previous[i]?.data);
  state.files = merged;
  const kept = new Set(merged.map((row) => row.name));
  state.maps = Object.fromEntries(Object.entries(state.maps).filter(([name]) => kept.has(name)));
  if (changed) await persist();
  return changed;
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
  return `
    <div class="drop" data-drop="${id}">
      <input id="${id}" type="file" accept=".csv,text/csv" multiple>
      <label class="drop-label" for="${id}">
        <strong>Drop CSV statements here</strong>
        <span>or click to choose files. They stay in this browser.</span>
      </label>
    </div>
    <div class="file-actions">
      <button class="secondary" id="try-sample" type="button">Try sample statements</button>
    </div>`;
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
      const records = [];
      for (const path of SAMPLE_FILES) {
        const res = await fetch(path);
        if (!res.ok) throw new Error(`Could not load ${path}`);
        const name = path.split("/").pop();
        records.push({ name, data: new Uint8Array(await res.arrayBuffer()) });
      }
      await rememberUploads(records);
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
      <label class="field">Account name<input data-card value="${escapeHtml(mapping.card || accountNameFromFilename(name) || "Account")}"></label>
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

function statementsReadHtml(recognized) {
  const table = `
    <div class="table-wrap statement-table">
      <table>
        <thead><tr><th>File</th><th>Account</th><th class="num">Rows</th><th>Columns</th></tr></thead>
        <tbody>
          ${recognized
            .map(
              (r) => `<tr>
                <td>${escapeHtml(r.name)}</td>
                <td>${escapeHtml((r.accounts || []).join(", ") || "—")}</td>
                <td class="num">${Number(r.rows_kept).toLocaleString("en-US")}</td>
                <td>${columnPills(r.columns_used)}</td>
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
              <span class="rows">${Number(r.rows_kept).toLocaleString("en-US")} rows</span>
            </header>
            ${columnPills(r.columns_used)}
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
  let body = `
    <h1>Statements</h1>
    <p class="caption">Add files, or correct a column guess. A copy stays in this browser until you forget it. Anyone using this browser can open the app and see those statements.</p>
    ${uploadControls("add-statements")}
    <div class="file-actions">
      ${files.length ? `<button class="danger" id="forget" type="button">Forget saved statements</button>` : ""}
    </div>
    ${state.memoryError ? `<p class="caption">${escapeHtml(state.memoryError)}</p>` : ""}
  `;
  if (!files.length) {
    body += `<div class="info">No files yet. Select the CSVs from your statements folder to see the charts.</div>`;
  } else if (result) {
    const stats = result.stats;
    body += `<h2>What was read</h2>
      <p><strong>${stats.final.toLocaleString()}</strong> transactions from <strong>${stats.recognized}</strong> file${stats.recognized === 1 ? "" : "s"}
      ${stats.duplicates_removed ? ` · ${stats.duplicates_removed.toLocaleString()} overlapping rows removed` : ""}</p>`;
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
    }
    const skipped = result.reports.filter((r) => r.status === "unrecognized" || r.status === "error");
    if (skipped.length) {
      body += `<h2>Couldn't read</h2>`;
      for (const report of skipped) {
        if (report.status === "error") {
          body += `<div class="error">${escapeHtml(report.name)}: ${escapeHtml(report.message)}</div>`;
        } else {
          body += `<details open><summary>${escapeHtml(report.name)}</summary>
            <p class="caption">${escapeHtml(report.message)}</p>
            <p class="caption">Columns: ${escapeHtml((report.headers || []).join(" · "))}</p>
            ${mappingEditorHtml(report.name, report.headers, report.mapping || fileMapping())}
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
      render();
    };
  }
  const from = document.getElementById(`${prefix}custom-from`);
  const to = document.getElementById(`${prefix}custom-to`);
  if (from) from.onchange = () => { state.customFrom = from.value; render(); };
  if (to) to.onchange = () => { state.customTo = to.value; render(); };
  const keep = document.getElementById(`${prefix}keep-partial`);
  if (keep) {
    keep.onchange = () => {
      state.keepPartial = keep.checked;
      render();
    };
  }
}

function bindSidebar(rows) {
  document.querySelectorAll("[data-page]").forEach((btn) => {
    btn.onclick = () => {
      state.page = btn.dataset.page;
      state.filtersOpen = false;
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

let lastChartSpec = null;

function muteAxes(layout) {
  for (const key of Object.keys(layout)) {
    if (!/^xaxis\d*$|^yaxis\d*$/.test(key) || !layout[key]) continue;
    layout[key] = {
      ...layout[key],
      gridcolor: GRID,
      zerolinecolor: GRID,
      gridwidth: 1,
      zerolinewidth: 1,
    };
  }
}

function conciseMonthLabel(label, labels) {
  const years = new Set(labels.map((item) => String(item).split(" ")[1]).filter(Boolean));
  if (years.size === 1) return String(label).split(" ")[0];
  return label;
}

function thinMonthTicks(axis, labels) {
  if (!axis || !labels?.length) return axis;
  const step = labels.length > 6 ? 2 : 1;
  const chosen = labels.filter((_, i) => i % step === 0);
  const last = labels[labels.length - 1];
  if (chosen[chosen.length - 1] !== last) {
    if (labels.indexOf(chosen[chosen.length - 1]) === labels.length - 2) {
      chosen[chosen.length - 1] = last;
    } else {
      chosen.push(last);
    }
  }
  return {
    ...axis,
    tickmode: "array",
    tickvals: chosen,
    ticktext: chosen.map((label) => conciseMonthLabel(label, labels)),
    tickangle: 0,
    tickfont: { size: 10 },
  };
}

function traceColor(trace) {
  if (typeof trace.marker?.color === "string") return trace.marker.color;
  if (Array.isArray(trace.marker?.color) && typeof trace.marker.color[0] === "string") {
    return trace.marker.color[0];
  }
  if (trace.line?.color) return trace.line.color;
  return "#94a3b8";
}

function renderMobileLegend(traces) {
  const host = document.getElementById("chart-legend");
  if (!host) return;
  if (!isNarrow(MOBILE_CHART)) {
    host.innerHTML = "";
    host.classList.add("hidden");
    return;
  }
  const items = traces.filter((trace) => trace.showlegend !== false && trace.name);
  host.classList.remove("hidden");
  host.innerHTML = items
    .map((trace) => {
      const color = escapeHtml(traceColor(trace));
      const swatch = trace.type === "scatter"
        ? `<i class="legend-line" style="background:${color}"></i>`
        : `<i style="background:${color}"></i>`;
      return `<span class="legend-item">${swatch}${escapeHtml(trace.name)}</span>`;
    })
    .join("");
}

function shortenMobileAnnotation(text) {
  return String(text || "")
    .replace(/ \(top \d+ \+ Other\)/, "")
    .replace(" (top series)", "")
    .replace("Average per month (÷ ", "Avg / month (÷ ");
}

function isFooterAnnotation(note) {
  return note?.yref === "paper" && typeof note.y === "number" && note.y < 0;
}

function seriesForAxis(traces, axisKey) {
  return traces.filter((trace) => {
    if (trace.orientation === "h") return false;
    if (axisKey === "y2") return trace.yaxis === "y2";
    return !trace.yaxis || trace.yaxis === "y";
  });
}

function axisMaxValue(traces, axisKey, stacked) {
  const series = seriesForAxis(traces, axisKey);
  if (stacked && series.some((trace) => trace.type === "bar")) {
    const length = Math.max(0, ...series.map((trace) => (Array.isArray(trace.y) ? trace.y.length : 0)));
    let max = 0;
    for (let index = 0; index < length; index += 1) {
      const total = series
        .filter((trace) => trace.type === "bar")
        .reduce((sum, trace) => sum + (Number(trace.y?.[index]) || 0), 0);
      if (total > max) max = total;
    }
    const lineMax = maxTraceValue(
      series.filter((trace) => trace.type === "scatter"),
      { axis: "y" },
    );
    return Math.max(max, lineMax);
  }
  return maxTraceValue(series, { axis: "y" });
}

function applyCompactYAxis(axis, traces, axisKey, { stacked = false } = {}) {
  if (!axis) return axis;
  const max = axisMaxValue(traces, axisKey, stacked);
  const rangeMax = Array.isArray(axis.range) ? Number(axis.range[1]) || max : max * 1.18;
  const ticks = compactTickSpec(rangeMax || max || 1);
  delete ticks.range;
  return {
    ...axis,
    ...ticks,
    range: axis.range,
    title: "",
    automargin: true,
  };
}

function applyCompactXAxis(axis, maxValue) {
  if (!axis) return axis;
  const ticks = compactTickSpec(maxValue || axis.range?.[1] || 1);
  delete ticks.range;
  return {
    ...axis,
    ...ticks,
    range: axis.range,
    title: "",
    automargin: true,
  };
}

function drawChart(spec) {
  lastChartSpec = spec;
  const el = document.getElementById("chart");
  if (!el || !window.Plotly) return;
  let traces = spec.traces;
  const layout = {
    ...spec.layout,
    margin: { ...(spec.layout.margin || {}) },
    legend: { ...(spec.layout.legend || {}) },
    annotations: [...(spec.layout.annotations || [])],
  };
  if (spec.layout.xaxis) layout.xaxis = { ...spec.layout.xaxis };
  if (spec.layout.yaxis) layout.yaxis = { ...spec.layout.yaxis };
  if (spec.layout.xaxis2) layout.xaxis2 = { ...spec.layout.xaxis2 };
  if (spec.layout.yaxis2) layout.yaxis2 = { ...spec.layout.yaxis2 };
  muteAxes(layout);
  const horizontal = traces.some((trace) => trace.orientation === "h");
  if (isNarrow(MOBILE_CHART)) {
    traces = spec.traces.map((trace) =>
      trace.text ? { ...trace, textposition: "none", text: undefined } : trace,
    );
    layout.title = { text: "" };
    layout.showlegend = false;
    layout.margin = {
      t: layout.yaxis2 ? 28 : 18,
      r: 8,
      l: horizontal ? 70 : 38,
      b: 52,
    };
    layout.height = layout.yaxis2 ? 860 : 430;
    const monthLabels =
      traces.find((trace) => Array.isArray(trace.x) && trace.xaxis === "x2")?.x ||
      traces.find((trace) => Array.isArray(trace.x) && (trace.type === "bar" || trace.type === "scatter") && trace.orientation !== "h")?.x;
    if (layout.xaxis2) layout.xaxis2 = { ...thinMonthTicks(layout.xaxis2, monthLabels), title: "" };
    else if (layout.xaxis && !horizontal) layout.xaxis = { ...thinMonthTicks(layout.xaxis, monthLabels), title: "" };
    if (horizontal && layout.xaxis) {
      layout.xaxis = applyCompactXAxis(layout.xaxis, layout.xaxis.range?.[1]);
    }
    if (layout.yaxis2) {
      layout.yaxis = { ...layout.yaxis, domain: [0.60, 0.92] };
      layout.yaxis2 = applyCompactYAxis(
        { ...layout.yaxis2, domain: [0, 0.42] },
        traces,
        "y2",
        { stacked: traces.some((trace) => trace.xaxis === "x2" && trace.type === "bar") },
      );
    } else if (layout.yaxis && !horizontal) {
      layout.yaxis = applyCompactYAxis(layout.yaxis, traces, "y", {
        stacked: layout.barmode === "stack",
      });
    }
    const footnotes = (layout.annotations || []).filter(isFooterAnnotation);
    layout.annotations = (layout.annotations || [])
      .filter((note) => !isFooterAnnotation(note))
      .map((note) => {
        if (isCategoryLabel(note)) return note;
        const text = shortenMobileAnnotation(note.text);
        if (note.y > 0.9) return { ...note, text, y: 0.955, font: { size: 12 } };
        if (note.y > 0.4 && note.y < 0.55) return { ...note, text, y: 0.475, font: { size: 12 } };
        return { ...note, text };
      });
    const footnoteEl = document.getElementById("chart-footnote");
    if (footnoteEl) footnoteEl.textContent = footnotes.map((note) => note.text).join(" · ");
  } else {
    layout.margin = {
      ...layout.margin,
      r: Math.min(layout.margin.r ?? 16, 16),
      l: horizontal ? Math.min(layout.margin.l ?? 64, 76) : Math.min(layout.margin.l ?? 52, 56),
    };
    const footnoteEl = document.getElementById("chart-footnote");
    if (footnoteEl) footnoteEl.textContent = "";
  }
  refineCategoryLabels(layout, traces, el.clientWidth || window.innerWidth);
  renderMobileLegend(traces);
  window.Plotly.newPlot(el, traces, layout, {
    responsive: true,
    displaylogo: false,
    displayModeBar: !isNarrow(MOBILE_CHART),
  });
}

let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (lastChartSpec && document.getElementById("chart")) {
      if (state.page === "By card" && state.cardBarMode === "auto") render();
      else drawChart(lastChartSpec);
    }
  }, 120);
});

function noCardsSelected(filters) {
  return Boolean(filters.cardSet && filters.cardSet.size === 0);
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
  const title = state.catTitle.trim() || (filters.ranged ? `Spending by category (${filters.dateRange.label})` : null);
  const spec = plotCategoriesPlotly(categories, totals, months, monthly, {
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
    <div id="chart-legend" class="chart-legend hidden"></div>
    <div id="chart" class="chart"></div>
    <p id="chart-footnote" class="chart-footnote"></p>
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
        Object.entries(totals)
          .sort((a, b) => b[1] - a[1])
          .map(([category, total]) => ({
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
  return { html, spec, bind() {
    document.getElementById("cat-mode").onchange = (e) => { state.catMode = e.target.value; render(); };
    bindChartTitle("cat-title", (value) => { state.catTitle = value; });
    document.getElementById("cat-topn").oninput = (e) => {
      state.catTopN = Number(e.target.value);
      document.getElementById("cat-topn-val").textContent = state.catTopN;
    };
    document.getElementById("cat-topn").onchange = () => render();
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
  const title = state.avgTitle.trim() || (filters.ranged ? `Average monthly spend by category (${filters.dateRange.label})` : null);
  const spec = plotCategoryAveragesPlotly(categories, totals, months, monthly, {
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
    <div id="chart-legend" class="chart-legend hidden"></div>
    <div id="chart" class="chart"></div>
    <p id="chart-footnote" class="chart-footnote"></p>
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
        Object.entries(averages)
          .sort((a, b) => b[1] - a[1])
          .map(([category, avg]) => ({
            category,
            avg_per_month: avg.toFixed(2),
            period_total: (totals[category] || 0).toFixed(2),
            on_chart: named.includes(category) ? "named" : "in Other",
          })),
        ["category", "avg_per_month", "period_total", "on_chart"],
      )}
    </details>`;
  return { html, spec, bind() {
    document.getElementById("avg-mode").onchange = (e) => { state.avgMode = e.target.value; render(); };
    bindChartTitle("avg-title", (value) => { state.avgTitle = value; });
    document.getElementById("avg-topn").onchange = (e) => { state.avgTopN = Number(e.target.value); render(); };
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
    const title = state.cardTitle.trim() || (filters.ranged ? `Monthly spending (${filters.dateRange.label})` : null);
    const barmode = effectiveCardBarMode();
    const spec = plotMonthlyPlotly(months, cardNames, data, { window: win, title, barmode });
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
      <div id="chart-legend" class="chart-legend hidden"></div>
      <div id="chart" class="chart"></div>
      <p id="chart-footnote" class="chart-footnote"></p>
      ${metricsHtml([
        { label: "Total spend", value: money(total) },
        { label: "Monthly avg", value: money(avg) },
        { label: "Months", value: String(months.length) },
        { label: "Cards", value: String(cardNames.length) },
      ])}
      <details>
        <summary>Per-card totals</summary>
        ${tableHtml(
          cardNames.map((card) => ({
            card,
            total: months.reduce((sum, m) => sum + (data[m]?.[card] || 0), 0).toFixed(2),
          })),
          ["card", "total"],
        )}
      </details>`;
    return { html, spec, bind() {
      document.getElementById("ma-window").onchange = (e) => { state.maWindow = Number(e.target.value) || 3; render(); };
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
        <p class="caption">Added to the ones already open, and kept in this browser.</p>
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
        const result = await forgetMemory();
        if (result.status !== "forgotten") state.memoryError = FORGET_FAILED;
        else state.memoryError = "";
        state.files = [];
        state.maps = {};
        state.importResult = null;
        state.showUpload = false;
        state.selectedCards = null;
        render();
      };
    }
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
    if (page?.spec) drawChart(page.spec);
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

async function boot() {
  const payload = await fetch("data/merchant_rules.json").then((r) => r.json());
  setRules(loadRules(payload));
  const memory = await loadMemory();
  if (memory.status === "loaded") {
    state.files = memory.files;
    state.maps = memory.maps || {};
    state.revision = memory.revision || 0;
    const rows = parseRows();
    state.page = rows.length ? "By category" : "Statements";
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
