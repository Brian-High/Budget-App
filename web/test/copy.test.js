/** Copy-level checks for the simplified interface.
 *
 * These pin the decisions from the UX audit so they cannot creep back: one name
 * per view, plain-language category modes, no repeated date ranges, no debug
 * tables, and no chart-title fields.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

test("one plain name per view, shared by the rail and the mobile tabs", () => {
  // Averages before Cards: the typical month is the common question, the card
  // split is the drill-in.
  assert.match(app, /const PAGES = \["Category", "Averages", "Cards", "Statements"\]/);
  assert.ok(!/By category|By card|Category averages/.test(app), "the old long names are gone");
});

test("the rail and the tabs render the views in PAGES order", () => {
  // One list feeds both navigations, so pinning the list is enough — but only
  // if nothing re-sorts it on the way out. navButtons() maps over PAGES and the
  // sidebar reuses it, so this checks the wiring rather than the words.
  const order = app.match(/const PAGES = \[([^\]]+)\]/)[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1));
  assert.deepEqual(order, ["Category", "Averages", "Cards", "Statements"]);
  const navButtons = app.slice(app.indexOf("function navButtons()"), app.indexOf("function sidebarHtml()"));
  assert.match(navButtons, /PAGES\.map/, "the nav is built from PAGES, not a second list");
  assert.ok(!/\.sort\(/.test(navButtons), "the nav is not re-sorted on the way out");
  const sidebar = app.slice(app.indexOf("function sidebarHtml()"), app.indexOf("function filtersButtonHtml"));
  assert.match(sidebar, /navButtons\(\)/, "the desktop rail uses the same nav");
  const topbar = app.slice(app.indexOf("function topbarHtml"), app.indexOf("function bindFilterControls"));
  assert.match(topbar, /navButtons\(\)/, "the mobile tabs use the same nav");
});

test("the three category modes read as plain choices", () => {
  assert.match(app, /\["merchant", "Smart \(recommended\)"\]/);
  assert.match(app, /\["bank", "Bank's categories"\]/);
  assert.match(app, /\["raw", "Exactly as written"\]/);
  assert.ok(!/Merchant rules \+ bank/.test(app), "no 'Merchant rules + bank' left");
  assert.ok(!/Bank only \(normalized\)/.test(app), "no 'normalized' left");
  assert.ok(!/Raw bank labels/.test(app), "no 'raw bank labels' left");
});

test("the landing page names the app and says what it does", () => {
  assert.match(app, /<p class="eyebrow">Budget<\/p>/);
  assert.match(app, /Upload your card statement CSVs to see where your money goes\. Nothing leaves your browser\./);
  assert.match(app, /id="try-sample-landing"/, "the sample is reachable from the first screen");
});

test("the upload page leads with the drop zone and one privacy line", () => {
  const upload = app.slice(app.indexOf("function renderUpload()"), app.indexOf("function mappingEditorHtml"));
  const dropAt = upload.indexOf('${uploadControls("statement-upload")}');
  const noteAt = upload.indexOf("privacy-note");
  assert.ok(dropAt > 0 && noteAt > dropAt, "the drop zone comes before the explanation");
  assert.equal(upload.match(/privacy-note/g).length, 1, "one privacy line, not three bullets");
  assert.ok(!/Stays in this browser|Opens next time|This browser only/.test(upload));
});

test("no chart-title field and no raw ISO bounds are offered", () => {
  assert.ok(!/Chart title/.test(app));
  assert.ok(!/Bounds:/.test(app), "no machine-formatted date bounds");
  assert.ok(!/chartTitleField|bindChartTitle/.test(app));
});

test("the debug tables and the extra summary blocks are gone", () => {
  assert.ok(!/Merchant rules report/.test(app));
  assert.ok(!/All categories \(by total\)/.test(app));
  assert.ok(!/Rule matches/.test(app));
  assert.ok(!/Named on chart/.test(app));
  assert.ok(!/Named categories \(rest/.test(app));
  assert.ok(!/buildRuleReport/.test(app));
});

test("the analyzer no longer repeats the range or the month total", () => {
  assert.ok(!/note: state\.preset === "ytd"/.test(app), "no second range note under the heading");
  assert.ok(!/Spending by \$\{model\.tab\} · /.test(app), "no range in the analyzer subtitle");
  // The expanded month list is headed by the row itself, so it passes no heading.
  assert.match(app, /analyzerTxList\(\s*analyzerTxRows\(\{ model, rows: loaded \}\),\s*"",/);
});

test("'Clear saved data' is confirmed before it wipes the browser copy", () => {
  assert.match(app, /id="forget"[^>]*>Clear saved data</);
  assert.match(app, /window\.confirm\(/);
  assert.ok(!/Forget saved statements/.test(app));
});

test("Statements names a card a card and a bank account an account", () => {
  // The rename control now covers both, so "Account name" exists — but only for
  // a bank file. A card row still says "Card name", and neither says "Account".
  assert.ok(!/Account name<\/label>/.test(app), "no bare 'Account name' label");
  assert.match(app, /Card name/);
  assert.match(app, /"Account name"/, "a bank account gets the wider word");
  assert.match(app, /accountKindLabel\(report\.account_kind\)/);
  assert.match(app, /<summary>Advanced<\/summary>/);
  assert.ok(!/Columns were guessed\. Change one below/.test(app));
  assert.ok(!/id="edit-choice"/.test(app), "no dead edit-columns picker");
});

test("the 'partial edge months' checkbox and its footnote are gone", () => {
  assert.ok(!/Keep partial edge months/.test(app));
  assert.ok(!/keep-partial/.test(app));
  assert.ok(!/Partial edge months are trimmed/.test(app));
});

test("the year-to-date range is not restated under the filter control", () => {
  assert.ok(!/ytdNoteHtml/.test(app));
  assert.match(app, /ytdFallbackNote/, "only the older-year fallback keeps a note");
});

test("mobile tabs are a comfortable tap target", () => {
  const rule = css.match(/\.topbar \.nav button \{[^}]*\}/)[0];
  assert.match(rule, /min-height:\s*2\.75rem/);
  assert.match(rule, /font-size:\s*0\.82rem/);
});

test("the average label is legible rather than 9px", () => {
  const label = css.match(/\.sa-avg-label\s*\{[^}]*\}/)[0];
  const size = Number(label.match(/font-size:\s*var\(--sa-label-font\)/) ? 1 : 0);
  assert.equal(size, 1, "the label still uses the shared font variable");
  const vars = css.match(/\.spend-analyzer\s*\{[^}]*--sa-label-font:[^;]+;/)[0];
  const rem = Number(vars.match(/--sa-label-font:\s*([\d.]+)rem/)[1]);
  assert.ok(rem >= 0.68, `--sa-label-font is ${rem}rem, which is still tiny`);
});

test("the Spending / Cash flow switch says what each view is for, in plain words", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const fn = app.slice(app.indexOf("function modeSwitchHtml"), app.indexOf("function decisionChipsHtml"));
  assert.match(fn, /"Spending", "Where your money goes"/);
  assert.match(fn, /"Cash flow", "What came in and what stayed"/);
  // Two choices, both always visible, and the chosen one marked for a screen
  // reader rather than only coloured.
  assert.match(fn, /aria-pressed="\$\{state\.mode === value \? "true" : "false"\}"/);
  assert.match(fn, /role="group" aria-label="View"/);
  // No jargon in either hint.
  assert.ok(!/inflow|outflow|net|reconcil/i.test(fn), "the switch explains itself without accounting words");
});

test("cash flow never uses accounting jargon where a plain word will do", () => {
  const view = readFileSync(new URL("../js/cash_flow_view.js", import.meta.url), "utf8");
  // The user-facing strings are the ones in the markup and the notes.
  for (const banned of ["Inflows", "Outflows", "Net cash", "Reconciliation", "Debits", "Credits"]) {
    assert.ok(!view.includes(banned), `cash flow says "${banned}"`);
  }
  assert.match(view, /Money in/);
  assert.match(view, /Money out/);
  assert.match(view, /Kept/);
  assert.match(view, /Where it came from/);
  assert.match(view, /Where it went/);
});

test("the cash flow card states its totals once, in the tiles", () => {
  // The card used to say the same three numbers three times: a subtitle, the
  // four tiles, and a sentence under them. The tiles are the statement.
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const card = app.slice(app.indexOf("function cashFlowPage"), app.indexOf("function cashRangeCaption"));
  assert.ok(!/cashChartLabel/.test(card), "no subtitle repeating the tiles in a sentence");
  assert.match(card, /cashSummaryHtml\(model\)/, "the tiles carry the numbers");
  // One line under the chart, not two.
  assert.match(card, /Tap a month to see where its money came from and went\./);
  assert.ok(!/where its money came from and where it went/.test(card), "the longer line is gone");

  const view = readFileSync(new URL("../js/cash_flow_view.js", import.meta.url), "utf8");
  const summary = view.slice(view.indexOf("export function summaryHtml"), view.indexOf("export function rateNote"));
  assert.ok(!/You kept/.test(summary), "no sentence restating the tiles");
});

test("the cash flow range is named only when nothing else names it", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const fn = app.slice(app.indexOf("function cashRangeCaption"), app.indexOf("function bindCashFlowEmpty"));
  // Cash flow has no caption under a page heading, so it names its own range —
  // and says nothing when the range is all time.
  assert.match(fn, /rangeCaption\(filters\.dateRange\)/);
  assert.match(fn, /range === "all time"/);
});
