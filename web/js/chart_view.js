/** Mount custom category, card, and averages charts with transaction drill-down. */

import {
  monthTitle,
  transactionsForMonth,
  transactionsForMonthCard,
  transactionsForMonthCategory,
  transactionsForPlotCategory,
} from "./drilldown.js";
import { horizontalBarsHtml, layoutBarNames } from "./html_bars.js";
import { renderBarChart, renderLegend, renderLineChart } from "./svg_charts.js";
import { TX_PAGE_SIZE, escapeHtml, transactionListHtml } from "./tx_list.js";

function panelActions(buttons) {
  return buttons
    .map(
      (button) =>
        `<button class="ghost compact" type="button" data-inspect-action="${escapeHtml(button.id)}">${escapeHtml(button.label)}</button>`,
    )
    .join("");
}

function bindTxControls(root, state, rerender) {
  root.querySelectorAll("[data-tx-sort]").forEach((btn) => {
    btn.onclick = () => {
      state.txSort = btn.dataset.txSort;
      state.txShown = TX_PAGE_SIZE;
      rerender();
    };
  });
  const more = root.querySelector("[data-tx-more]");
  if (more) {
    more.onclick = () => {
      state.txShown = (state.txShown || TX_PAGE_SIZE) + TX_PAGE_SIZE;
      rerender();
    };
  }
  root.querySelectorAll("[data-inspect-action]").forEach((btn) => {
    btn.onclick = () => {
      const action = btn.dataset.inspectAction;
      if (action === "clear") state.inspect = null;
      else if (action === "month" && state.inspect) {
        state.inspect = { ...state.inspect, category: null, card: null, allMonth: true };
      }
      state.txShown = TX_PAGE_SIZE;
      rerender();
    };
  });
}

function bindLegend(root, state, rerender, { highlightOnly = false } = {}) {
  root.querySelectorAll("[data-legend]").forEach((btn) => {
    btn.onclick = () => {
      const name = btn.dataset.legend;
      if (highlightOnly) {
        state.highlightSeries = state.highlightSeries === name ? null : name;
        if (state.highlightSeries) {
          state.inspect = { category: name, month: null, card: null, allMonth: false };
          state.txShown = TX_PAGE_SIZE;
        } else if (state.inspect?.category === name && !state.inspect.month) {
          state.inspect = null;
        }
      } else if (state.highlightSeries === name) {
        state.highlightSeries = null;
      } else {
        state.highlightSeries = name;
      }
      rerender();
    };
  });
}

function categoryInspectRows(rows, model, inspect) {
  if (!inspect) return [];
  if (inspect.month && inspect.category) {
    return transactionsForMonthCategory(rows, inspect.month, inspect.category, model.named, model.remainder);
  }
  if (inspect.month) return transactionsForMonth(rows, inspect.month);
  if (inspect.category) {
    return transactionsForPlotCategory(rows, inspect.category, model.named, model.remainder);
  }
  return [];
}

function cardInspectRows(rows, inspect) {
  if (!inspect) return [];
  if (inspect.month && inspect.card) return transactionsForMonthCard(rows, inspect.month, inspect.card);
  if (inspect.month) return transactionsForMonth(rows, inspect.month);
  if (inspect.card) return rows.filter((row) => row.card === inspect.card);
  return [];
}

function inspectHeading(inspect, { card = false } = {}) {
  if (!inspect) return "";
  const month = inspect.month ? monthTitle(inspect.month) : "";
  if (card) {
    if (inspect.month && inspect.card) return `${month} · ${inspect.card}`;
    if (inspect.month) return month;
    if (inspect.card) return inspect.card;
    return "";
  }
  if (inspect.month && inspect.category) return `${month} · ${inspect.category}`;
  if (inspect.month) return month;
  if (inspect.category) return inspect.category;
  return "";
}

export function mountCategoryCharts(host, { model, rows, state, rerender }) {
  if (!host) return;
  const expandRows = state.expandedCategory
    ? transactionsForPlotCategory(rows, state.expandedCategory, model.named, model.remainder)
    : [];
  const expandHtml = state.expandedCategory
    ? transactionListHtml({
        rows: expandRows,
        sort: state.txSort,
        shown: state.txShown,
        showCategory: state.expandedCategory === "Other",
        heading: state.expandedCategory,
        listId: "hbar-tx",
      })
    : "";
  const inspectRows = categoryInspectRows(rows, model, state.inspect);
  const inspectHtml = state.inspect
    ? transactionListHtml({
        rows: inspectRows,
        sort: state.txSort,
        shown: state.txShown,
        showCategory: state.inspect.category === "Other" || !state.inspect.category,
        heading: inspectHeading(state.inspect),
        listId: "inspect-tx",
        actionsHtml: panelActions([
          ...(state.inspect.month && state.inspect.category
            ? [{ id: "month", label: `All ${monthTitle(state.inspect.month)}` }]
            : []),
          { id: "clear", label: "Clear" },
        ]),
      })
    : `<p class="caption chart-hint">Click a month segment to inspect its transactions.</p>`;

  host.innerHTML = `
    <h2 class="chart-heading" id="hbar-title">${escapeHtml(model.totalsTitle)}</h2>
    <p class="caption chart-hint">Click a category bar to see its transactions.</p>
    ${horizontalBarsHtml({ bars: model.bars, expanded: state.expandedCategory, expandHtml })}
    <h2 class="chart-heading" id="monthly-title">${escapeHtml(model.monthlyTitle)}</h2>
    <div id="chart-legend" class="chart-legend interactive"></div>
    <div id="monthly-chart" class="svg-chart"></div>
    <div id="inspect-host">${inspectHtml}</div>
  `;

  layoutBarNames(host);
  renderLegend(host.querySelector("#chart-legend"), model.series, {
    hidden: state.hiddenSeries,
    highlight: state.highlightSeries,
  });
  renderBarChart(host.querySelector("#monthly-chart"), { ...model, barmode: "stack", title: model.monthlyTitle }, {
    hidden: state.hiddenSeries,
    highlight: state.highlightSeries,
    selected: state.inspect,
    onSegmentClick: ({ month, series }) => {
      state.inspect = { month, category: series, card: null, allMonth: false };
      state.txShown = TX_PAGE_SIZE;
      rerender();
    },
  });

  host.querySelectorAll("[data-hbar]").forEach((btn) => {
    btn.onclick = () => {
      const category = btn.dataset.hbar;
      state.expandedCategory = state.expandedCategory === category ? null : category;
      state.txShown = TX_PAGE_SIZE;
      rerender();
    };
  });
  bindLegend(host, state, rerender);
  bindTxControls(host, state, rerender);
}

export function mountAveragesCharts(host, { model, rows, state, rerender }) {
  if (!host) return;
  const expandRows = state.expandedCategory
    ? transactionsForPlotCategory(rows, state.expandedCategory, model.named, model.remainder)
    : [];
  const expandHtml = state.expandedCategory
    ? transactionListHtml({
        rows: expandRows,
        sort: state.txSort,
        shown: state.txShown,
        showCategory: state.expandedCategory === "Other",
        heading: state.expandedCategory,
        listId: "hbar-tx",
      })
    : "";
  const inspectRows = categoryInspectRows(rows, model, state.inspect);
  const inspectHtml = state.inspect
    ? transactionListHtml({
        rows: inspectRows,
        sort: state.txSort,
        shown: state.txShown,
        showCategory: state.inspect.category === "Other" || !state.inspect.category,
        heading: inspectHeading(state.inspect),
        listId: "inspect-tx",
        actionsHtml: panelActions([
          ...(state.inspect.month && state.inspect.category
            ? [{ id: "month", label: `All ${monthTitle(state.inspect.month)}` }]
            : []),
          { id: "clear", label: "Clear" },
        ]),
      })
    : `<p class="caption chart-hint">Click a point or legend item to inspect its transactions.</p>`;

  host.innerHTML = `
    <h2 class="chart-heading" id="hbar-title">${escapeHtml(model.totalsTitle)}</h2>
    <p class="caption chart-hint">Click a category bar to see its transactions.</p>
    ${horizontalBarsHtml({
      bars: model.bars,
      expanded: state.expandedCategory,
      suffix: "/mo",
      expandHtml,
    })}
    ${model.averageNote ? `<p class="caption sa-avg-note">${escapeHtml(model.averageNote)}</p>` : ""}
    ${
      model.hasOneOffs
        ? `<p class="caption sa-avg-note">Excludes One-offs (${escapeHtml(
            model.oneOffsTotal.toLocaleString("en-US", {
              style: "currency",
              currency: "USD",
              maximumFractionDigits: 0,
            }),
          )}), so one big purchase doesn't inflate a typical month.</p>`
        : ""
    }
    <h2 class="chart-heading">${escapeHtml(model.monthlyTitle)}</h2>
    <div id="chart-legend" class="chart-legend interactive"></div>
    <div id="monthly-chart" class="svg-chart"></div>
    <div id="inspect-host">${inspectHtml}</div>
  `;

  layoutBarNames(host);
  renderLegend(host.querySelector("#chart-legend"), model.series, {
    hidden: state.hiddenSeries,
    highlight: state.highlightSeries,
    line: true,
  });
  renderLineChart(host.querySelector("#monthly-chart"), model, {
    hidden: state.hiddenSeries,
    highlight: state.highlightSeries,
    selected: state.inspect,
    onPointClick: ({ month, series }) => {
      state.inspect = { month, category: series, card: null, allMonth: false };
      state.highlightSeries = series;
      state.txShown = TX_PAGE_SIZE;
      rerender();
    },
  });

  host.querySelectorAll("[data-hbar]").forEach((btn) => {
    btn.onclick = () => {
      const category = btn.dataset.hbar;
      state.expandedCategory = state.expandedCategory === category ? null : category;
      state.txShown = TX_PAGE_SIZE;
      rerender();
    };
  });
  bindLegend(host, state, rerender, { highlightOnly: true });
  bindTxControls(host, state, rerender);
}

export function mountCardCharts(host, { model, rows, state, rerender }) {
  if (!host) return;
  const inspectRows = cardInspectRows(rows, state.inspect);
  const inspectHtml = state.inspect
    ? transactionListHtml({
        rows: inspectRows,
        sort: state.txSort,
        shown: state.txShown,
        heading: inspectHeading(state.inspect, { card: true }),
        listId: "inspect-tx",
        actionsHtml: panelActions([
          ...(state.inspect.month && state.inspect.card
            ? [{ id: "month", label: `Show all cards for ${monthTitle(state.inspect.month)}` }]
            : []),
          { id: "clear", label: "Clear" },
        ]),
      })
    : `<p class="caption chart-hint">Click a card bar to inspect its transactions.</p>`;

  host.innerHTML = `
    <h2 class="chart-heading">Monthly spending by card</h2>
    <div id="chart-legend" class="chart-legend interactive"></div>
    <div id="monthly-chart" class="svg-chart"></div>
    <div id="inspect-host">${inspectHtml}</div>
  `;

  renderLegend(host.querySelector("#chart-legend"), model.series, {
    hidden: state.hiddenSeries,
    highlight: state.highlightSeries,
  });
  renderBarChart(host.querySelector("#monthly-chart"), model, {
    hidden: state.hiddenSeries,
    highlight: state.highlightSeries,
    selected: state.inspect,
    height: window.innerWidth < 768 ? 300 : 420,
    onSegmentClick: ({ month, series }) => {
      state.inspect = { month, card: series, category: null, allMonth: false };
      state.txShown = TX_PAGE_SIZE;
      rerender();
    },
  });
  bindLegend(host, state, rerender);
  bindTxControls(host, state, rerender);
}

export function resetDrillState(state) {
  state.expandedCategory = null;
  state.inspect = null;
  state.txSort = "date";
  state.txShown = TX_PAGE_SIZE;
  state.hiddenSeries = [];
  state.highlightSeries = null;
  state.analyzerMonth = null;
  state.analyzerRow = null;
  state.analyzerMonthOpen = false;
  state.analyzerAll = false;
  state.analyzerYear = null;
}
