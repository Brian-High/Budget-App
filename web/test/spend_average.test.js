/** Average monthly spend line on the analyzer's month chart. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { importStatementFiles } from "../js/import_mapping.js";
import { loadRules, setRules } from "../js/merchant_rules.js";
import {
  CORE_CATEGORIES,
  aggregate,
  dropEdgePartialMonths as dropEdgeCats,
  loadTransactions,
} from "../js/plot_categories.js";
import { buildAveragesChartModel } from "../js/chart_models.js";
import {
  averageMonthlySpend,
  buildSpendAnalyzerModel,
  isPartialMonth,
  BAR_HEADROOM,
} from "../js/spend_analyzer.js";
import { spendAnalyzerHtml, averageLinePct, averageFootnoteText } from "../js/spend_analyzer_view.js";

const rulesPayload = JSON.parse(readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"));
setRules(loadRules(rulesPayload));

const SAMPLE_FILES = ["2026 Amex.csv", "2026 Discover.csv", "2026 Journey.csv"];

function sampleRows() {
  return importStatementFiles(
    SAMPLE_FILES.map((name) => [name, readFileSync(new URL(`../sample/${name}`, import.meta.url), "utf8")]),
  ).transactions;
}

function categoryRows() {
  return dropEdgeCats(
    loadTransactions({
      rows: sampleRows(),
      normalize: true,
      useMerchantRules: true,
      dropVenmoPaybacks: false,
    }),
  );
}

function bars(pairs) {
  return pairs.map(([month, total]) => ({ month, total }));
}

test("the average is the mean of the months the chart shows", () => {
  const result = averageMonthlySpend(bars([["2026-01", 100], ["2026-02", 200], ["2026-03", 300]]), {
    today: "2026-12-28",
  });
  assert.equal(result.average, 200);
  assert.equal(result.count, 3);
  assert.deepEqual(result.included, ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(result.excluded, []);
});

test("months with no spending still count, because the chart shows them", () => {
  const result = averageMonthlySpend(bars([["2026-01", 100], ["2026-02", 0], ["2026-03", 200]]), {
    today: "2026-12-28",
  });
  assert.equal(result.average, 100);
  assert.equal(result.count, 3);
});

test("a still-running current month is excluded so it cannot drag the line down", () => {
  const result = averageMonthlySpend(
    bars([["2026-01", 100], ["2026-02", 200], ["2026-03", 300], ["2026-04", 20]]),
    { today: "2026-04-10" },
  );
  assert.equal(result.average, 200);
  assert.equal(result.count, 3);
  assert.deepEqual(result.excluded, ["2026-04"]);
});

test("a finished current month is included", () => {
  const result = averageMonthlySpend(bars([["2026-01", 100], ["2026-02", 300]]), { today: "2026-02-28" });
  assert.equal(result.count, 2);
  assert.equal(result.average, 200);
  assert.deepEqual(result.excluded, []);
});

test("a past year is never treated as partial", () => {
  const result = averageMonthlySpend(bars([["2025-01", 100], ["2025-02", 200]]), { today: "2026-01-05" });
  assert.equal(result.average, 150);
  assert.deepEqual(result.excluded, []);
});

test("when every shown month is partial the newest is still averaged", () => {
  const result = averageMonthlySpend(bars([["2026-05", 50]]), { today: "2026-05-03" });
  assert.equal(result.count, 1);
  assert.equal(result.average, 50);
  assert.deepEqual(result.excluded, []);
});

test("no bars yields a zero average and no count", () => {
  const result = averageMonthlySpend([], { today: "2026-12-28" });
  assert.equal(result.average, 0);
  assert.equal(result.count, 0);
});

test("isPartialMonth only flags the calendar month we are inside", () => {
  assert.equal(isPartialMonth("2026-04", "2026-04-10"), true);
  assert.equal(isPartialMonth("2026-04", "2026-04-30"), false);
  assert.equal(isPartialMonth("2026-03", "2026-04-10"), false);
  assert.equal(isPartialMonth("2025-04", "2026-04-10"), false);
  assert.equal(isPartialMonth("nonsense", "2026-04-10"), false);
});

test("the average matches the rendered month bars for the sample statements", () => {
  const rows = categoryRows();
  // Dec 28 is still inside December, so that month is partial and left out.
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  assert.deepEqual(model.average.excluded, ["2026-12"]);
  const full = model.months.filter((bar) => !model.average.excluded.includes(bar.month));
  const total = full.reduce((sum, bar) => sum + bar.total, 0);
  assert.equal(model.average.count, full.length);
  assert.ok(Math.abs(model.average.average - total / full.length) < 1e-9);

  // Once the year is over, every month counts.
  const closed = buildSpendAnalyzerModel({ rows, today: "2027-01-05" });
  const closedTotal = closed.months.reduce((sum, bar) => sum + bar.total, 0);
  assert.equal(closed.average.count, closed.months.length);
  assert.ok(Math.abs(closed.average.average - closedTotal / closed.months.length) < 1e-9);
});

test("the average follows the card/account filter", () => {
  const rows = categoryRows();
  const all = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const amex = buildSpendAnalyzerModel({
    rows: rows.filter((row) => row.card === "Amex"),
    today: "2026-12-28",
  });
  assert.ok(amex.average.average > 0);
  assert.ok(amex.average.average < all.average.average);
});

test("the average follows the year being shown", () => {
  const rows = [
    { transaction_date: "2025-11-02", month: "2025-11", amount: 40, category: "Groceries", description: "SHOP" },
    { transaction_date: "2025-12-02", month: "2025-12", amount: 60, category: "Groceries", description: "SHOP" },
    { transaction_date: "2026-01-03", month: "2026-01", amount: 500, category: "Gas", description: "FUEL" },
  ];
  const latest = buildSpendAnalyzerModel({ rows, today: "2026-06-15" });
  assert.equal(latest.year, 2026);
  assert.equal(latest.average.average, 500);
  const older = buildSpendAnalyzerModel({ rows, year: 2025, today: "2026-06-15" });
  assert.equal(older.year, 2025);
  assert.equal(older.average.average, 50);
});

test("the average ignores the selected month", () => {
  const rows = categoryRows();
  const a = buildSpendAnalyzerModel({ rows, month: "2026-01", today: "2026-12-28" });
  const b = buildSpendAnalyzerModel({ rows, month: "2026-11", today: "2026-12-28" });
  assert.equal(a.average.average, b.average.average);
});

test("the chart renders the average line with its label", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const html = spendAnalyzerHtml({ model });
  assert.ok(html.includes("sa-avg-line"));
  assert.ok(html.includes("Avg $"));
  assert.match(html, /style="--sa-avg-pct:[\d.]+"/);
});

test("the average line sits between zero and the tallest bar", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const html = spendAnalyzerHtml({ model });
  const pct = Number(html.match(/--sa-avg-pct:([\d.]+)/)[1]);
  const peak = Math.max(...model.months.map((bar) => bar.total));
  // Bars are scaled against peak / BAR_HEADROOM to leave room for the line.
  const expected = (model.average.average / (peak / BAR_HEADROOM)) * 100;
  assert.ok(Math.abs(pct - expected) < 0.02, `${pct} != ${expected}`);
  assert.ok(pct > 0 && pct < 100);
});

test("the line's position matches the bars' scale: equal value means equal height", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const linePct = averageLinePct(model);
  assert.ok(linePct != null);
  // Every bar is drawn at heightPct of the track. A month whose value equals
  // the average must therefore reach exactly the line's height.
  const avg = model.average.average;
  const peak = Math.max(...model.months.map((bar) => bar.total));
  const scale = peak / BAR_HEADROOM;
  assert.ok(Math.abs(linePct - (avg / scale) * 100) < 1e-9);

  // Synthesise a month whose value is exactly the average and confirm its bar
  // top and the line land on the same percentage of the track.
  const synth = {
    ...model,
    months: [
      ...model.months,
      { month: "2026-13", total: avg, heightPct: (avg / scale) * 100, count: 1, selected: false },
    ],
  };
  const equalBar = synth.months[synth.months.length - 1];
  assert.ok(
    Math.abs(equalBar.heightPct - averageLinePct(synth)) < 1e-9,
    `bar at the average is ${equalBar.heightPct}%, line at ${averageLinePct(synth)}%`,
  );
});

test("months above the average reach past the line, months below do not", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const linePct = averageLinePct(model);
  const avg = model.average.average;
  for (const bar of model.months) {
    if (bar.total > avg + 1e-9) {
      assert.ok(bar.heightPct > linePct, `${bar.month} (${bar.total}) should poke above the line`);
    } else if (bar.total < avg - 1e-9) {
      assert.ok(bar.heightPct < linePct, `${bar.month} (${bar.total}) should fall short of the line`);
    } else {
      assert.ok(Math.abs(bar.heightPct - linePct) < 1e-9);
    }
  }
});

test("the tallest bar clears the line so the average is never above every bar", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const linePct = averageLinePct(model);
  const tallest = Math.max(...model.months.map((bar) => bar.heightPct));
  assert.ok(tallest > linePct, `tallest bar ${tallest}% must exceed the line at ${linePct}%`);
});

test("the line is not anchored to the whole chart container", () => {
  // The bug: the line was offset from the container bottom, which includes the
  // month-label row, so it drifted above the bars. The offset must be a
  // percentage of the bar track only.
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const avgLine = css.match(/\.sa-avg-line\s*\{[^}]*\}/)[0];
  assert.match(avgLine, /bottom:\s*calc\(var\(--sa-avg-pct, 0\) \* 1%\)/);
  const avgBox = css.match(/\.sa-avg\s*\{[^}]*\}/)[0];
  assert.match(avgBox, /height:\s*var\(--sa-track-h\)/, "the overlay must be the height of the bar track");
  assert.ok(!/--sa-label-h/.test(css), "no hardcoded label-row offset should remain");
});

test("the tallest bar leaves headroom so the average line never clips", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const tallest = Math.max(...model.months.map((bar) => bar.heightPct));
  assert.ok(tallest <= 100, "bars must not overflow the track");
  assert.ok(tallest <= BAR_HEADROOM * 100 + 1e-6, `tallest bar ${tallest} exceeds headroom`);
});

test("a partial month adds an asterisk and one short caveat, with no second copy of the number", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-10" });
  assert.deepEqual(model.average.excluded, ["2026-12"]);
  const html = spendAnalyzerHtml({ model });
  const amount = `$${Math.round(model.average.average).toLocaleString("en-US")}`;
  assert.ok(html.includes(`Avg ${amount}*`));
  assert.equal(html.split("sa-avg-note").length - 1, 1, "exactly one caveat");
  const note = averageFootnoteText(model);
  assert.equal(note, `* Dec isn't over yet, so the average uses the ${model.average.count} full months.`);
  assert.ok(!note.includes(amount), "the caveat must not restate the figure");
});

test("a finished year has no asterisk and no footnote", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2027-01-05" });
  assert.deepEqual(model.average.excluded, []);
  const html = spendAnalyzerHtml({ model });
  assert.ok(!html.includes("sa-avg-note"));
  assert.ok(!/Avg \$[\d,]+\*/.test(html));
});

test("month labels are constrained so the selected pill cannot cover its neighbour", () => {
  // Bug: labels were wider than their column, so they overflowed into the next
  // label and the opaque selected-month pill painted over it ("Nov" -> "No").
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const labelRule = css.match(/\.sa-month-label\s*\{[^}]*\}/)[0];
  assert.match(labelRule, /max-width:\s*100%/, "labels must not exceed their column");
  assert.match(labelRule, /box-sizing:\s*border-box/, "padding must be inside max-width");
  assert.match(labelRule, /white-space:\s*nowrap/);

  // And the row must not reserve so much per-column width that 12 short names
  // cannot fit on a phone.
  const mobile = css.match(/@media \(max-width: 860px\)[\s\S]*?\n\}/)[0];
  assert.match(mobile, /\.sa-months\s*\{\s*gap:\s*0\.0[0-9]rem/, "mobile gap must be tight");
  assert.match(mobile, /\.sa-month-label\s*\{[\s\S]*?font-size:\s*0\.5[0-9]rem/, "mobile label type must shrink");
});

test("an empty month set renders no average line", () => {
  const model = buildSpendAnalyzerModel({ rows: [], today: "2026-12-28" });
  const html = spendAnalyzerHtml({ model });
  assert.ok(!html.includes("sa-avg-line"));
});

test("the Averages tab divides by the same full months the analyzer uses", () => {
  const rows = categoryRows();
  const [categories, totals, months, monthly] = aggregate(rows, { always: CORE_CATEGORIES });
  const analyzer = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const averages = buildAveragesChartModel(categories, totals, months, monthly, { today: "2026-12-28" });

  // Dec is still running, so both sides leave it out and quote the same divisor.
  assert.deepEqual(analyzer.average.excluded, ["2026-12"]);
  assert.equal(averages.nMonths, analyzer.average.count);
  assert.equal(averages.nMonths, months.length - 1);

  // The headline "average per month" figure therefore agrees across the two tabs.
  const grand = Object.values(totals).reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(averages.grandAvg - grand / analyzer.average.count) < 1e-9);

  // And each category average is the period total over that same divisor.
  assert.ok(Math.abs(averages.barAvgs.Groceries - totals.Groceries / analyzer.average.count) < 1e-9);
});

test("the Averages tab shows the same single caveat as the analyzer", () => {
  const rows = categoryRows();
  const [categories, totals, months, monthly] = aggregate(rows, { always: CORE_CATEGORIES });
  const running = buildAveragesChartModel(categories, totals, months, monthly, { today: "2026-12-10" });
  const analyzer = buildSpendAnalyzerModel({ rows, today: "2026-12-10" });
  assert.equal(running.averageNote, averageFootnoteText(analyzer));
  assert.ok(running.averageNote.startsWith("* Dec isn't over yet"));

  // A finished year needs no caveat on either tab.
  const closed = buildAveragesChartModel(categories, totals, months, monthly, { today: "2027-01-05" });
  assert.equal(closed.averageNote, "");
});

test("the average label costs no horizontal space and cannot block a tap", () => {
  // The label used to reserve a right-hand gutter, which squeezed all twelve
  // bars left. It is now an overlay pill on the line: the plot must not pad for
  // it, and the overlay must be click-through so the month under it still works.
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const plotRule = css.match(/\.sa-plot \{[^}]*\}/);
  assert.ok(plotRule, ".sa-plot rule exists");
  assert.ok(!/padding-right/.test(plotRule[0]), "the plot must not reserve space for the label");
  assert.ok(!/--sa-gutter/.test(css), "the gutter variable is gone");

  const avgRule = css.match(/\.sa-avg \{[^}]*\}/);
  assert.ok(avgRule, ".sa-avg rule exists");
  assert.match(avgRule[0], /pointer-events:\s*none/, "the overlay is click-through");

  const labelRule = css.match(/\.sa-avg-label \{[^}]*\}/);
  assert.ok(labelRule, ".sa-avg-label rule exists");
  // Near-opaque, so the value stays readable over a bar.
  const bg = labelRule[0].match(/background:\s*rgba\(\s*12,\s*15,\s*20,\s*([\d.]+)\s*\)/);
  assert.ok(bg, "the label has a solid background");
  assert.ok(Number(bg[1]) >= 0.9, `label background is only ${bg[1]} opaque`);
  // Anchored to the right edge of the plot, not pushed outside it.
  assert.match(labelRule[0], /right:\s*[\d.]+rem/);
});

test("the label sits on the line, at the right end of the bars", () => {
  const rows = categoryRows();
  const model = buildSpendAnalyzerModel({ rows, today: "2026-12-28" });
  const html = spendAnalyzerHtml({ model });
  // The line and the label share one overlay box anchored to the same track.
  assert.match(html, /class="sa-avg" style="--sa-avg-pct:/);
  assert.match(html, /class="sa-avg-line"/);
  assert.match(html, /class="sa-avg-label">Avg \$/);
  // The overlay wraps the bars rather than sitting beside them.
  const plot = html.slice(html.indexOf('class="sa-plot"'));
  assert.ok(plot.indexOf("sa-avg") < plot.indexOf("sa-months"), "the line is inside the plot");
});
