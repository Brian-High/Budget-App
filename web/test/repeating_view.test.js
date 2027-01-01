/** The repeating-payment line in the sheet, and the list that leads to it. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { changesListHtml, editSheetHtml, repeatingListHtml, seriesScopeHtml } from "../js/decisions_view.js";
import { emptyDecisions, listDecisions, setSeriesDecision } from "../js/decisions.js";
import { detectSeries, listSeries, seriesLine, seriesWhen } from "../js/repeating.js";
import { loadRules, setRules } from "../js/merchant_rules.js";

const rulesPayload = JSON.parse(
  readFileSync(new URL("../data/merchant_rules.json", import.meta.url), "utf8"),
);
setRules(loadRules(rulesPayload));

function monthly(description, amount, { day = 2, months = 12 } = {}) {
  const rows = [];
  for (let month = 1; month <= months; month += 1) {
    rows.push({
      transaction_date: `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      description,
      amount: String(amount),
      card: "Checking",
      account_kind: "bank",
      direction: "out",
    });
  }
  return rows;
}

function sheet(overrides = {}) {
  return editSheetHtml({
    row: {
      tx_id: "t1",
      description: "VENMO PAYMENT TO R ELLISON",
      transaction_date: "2026-12-02",
      amount: "1850.00",
      card: "Checking ••3756",
      picked: "Rent",
    },
    categories: ["Rent", "Venmo & Zelle", "Groceries"],
    decisions: emptyDecisions(),
    current: "Venmo & Zelle",
    hidden: false,
    note: "",
    merchantCount: 36,
    scopeToMerchant: false,
    ...overrides,
  });
}

test("a charge in a series offers the repeating-payment answer beside the merchant one", () => {
  const [rent] = detectSeries(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const html = sheet({ series: rent });
  // Both answers are on the sheet, and they are separate controls.
  assert.match(html, /data-scope-merchant/);
  assert.match(html, /data-scope-series/);
  assert.match(html, /Use this category for every charge from Venmo/);
  assert.match(html, /Use this category for this repeating payment/);
  // And the series line says what it covers, in plain words.
  assert.match(html, /about \$1,850 · around the 2nd · 12 payments/);
  assert.match(html, /Not the other Venmo charges\./);
  assert.ok(!/data-scope-series[^>]*checked/.test(html), "not ticked unless the visitor says so");
});

test("a charge with no series gets no repeating-payment line", () => {
  const html = sheet();
  assert.ok(!html.includes("data-scope-series"), "no series, no line");
  assert.match(html, /data-scope-merchant/, "the merchant answer is still there");
});

test("the repeating-payment line says when the payment is already filed", () => {
  const [rent] = detectSeries(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  const html = seriesScopeHtml({ series: rent, seriesRule: { id: rent.id, category: "Rent" }, merchant: "Venmo" });
  assert.match(html, /now Rent/);
  assert.match(decisions.series[rent.id].category, /Rent/);
});

test("the repeating-payment line is ticked when the sheet opens on it", () => {
  const [rent] = detectSeries(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const html = sheet({ series: rent, scopeToSeries: true });
  assert.match(html, /data-scope-series checked/);
});

test("the list names every series with its payee, amount, day and count", () => {
  const series = [
    ...detectSeries(monthly("VENMO PAYMENT TO R ELLISON", 1850)),
    ...detectSeries(monthly("VERIZON WIRELESS", 95, { day: 11 })),
  ];
  const html = repeatingListHtml({ series: listSeries(series), open: true });
  assert.match(html, /Repeating payments/);
  assert.match(html, /Venmo/);
  assert.match(html, /about \$1,850 · around the 2nd · 12 payments/);
  assert.match(html, /Verizon Wireless/);
  assert.match(html, /about \$95 · around the 11th · 12 payments/);
  assert.match(html, /Not filed yet/);
  // One tap per series, and the sentence that says what the tap does.
  assert.equal(html.match(/data-series-open=/g).length, 2);
  assert.match(html, /not every charge from that payee/);
});

test("the list is folded away until it is opened", () => {
  const series = detectSeries(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const closed = repeatingListHtml({ series: listSeries(series), open: false });
  assert.match(closed, /data-repeating-toggle/);
  assert.match(closed, /See them/);
  assert.ok(!closed.includes("data-series-open"), "no rows while it is shut");
  const opened = repeatingListHtml({ series: listSeries(series), open: true });
  assert.match(opened, /Hide/);
  assert.match(opened, /data-series-open/);
});

test("the list hides a series too small to be worth a line", () => {
  const series = detectSeries(monthly("STARBUCKS 8821", 6.45));
  const html = repeatingListHtml({ series: listSeries(series), open: true });
  assert.ok(!html.includes("data-series-open"), "a $6 coffee is not worth a line");
  assert.match(html, /No repeating payments yet/, "and the empty state explains itself");
});

test("the list marks the series that already has a rule", () => {
  const series = detectSeries(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const decisions = setSeriesDecision(emptyDecisions(), series[0], { category: "Rent" });
  const html = repeatingListHtml({ series: listSeries(series, decisions), decisions, open: true });
  assert.match(html, /class="repeating-where filed">Rent</);
  assert.ok(!html.includes("Not filed yet"));
});

test("one filed series does not make its payee's other series look filed", () => {
  // The bug this pins: the rent and the utilities split are both Venmo, so a
  // lookup by payee alone marked both.
  const rent = detectSeries(monthly("VENMO PAYMENT TO LANDLORD", 1200, { day: 1 }))[0];
  const split = detectSeries(monthly("VENMO PAYMENT TO ROOMMATE", 45, { day: 15 }))[0];
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  const html = repeatingListHtml({ series: listSeries([rent, split], decisions), decisions, open: true });
  assert.match(html, /class="repeating-where filed">Rent</);
  assert.equal(html.match(/Not filed yet/g).length, 1, "the split is still unfiled");
});

test("a filed series reads as a payment in Your changes, not as a merchant", () => {
  const [rent] = detectSeries(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const decisions = setSeriesDecision(emptyDecisions(), rent, { category: "Rent" });
  const html = changesListHtml({
    rows: listDecisions(decisions),
    categories: ["Rent"],
    decisions,
  });
  assert.match(html, /Venmo, about \$1,850 around the 2nd → Rent/);
  assert.match(html, /One repeating payment, not every charge from that payee/);
  assert.match(html, /data-remove-decision="[^"]+" data-remove-kind="series"/);
});

test("the sheet's wording stays plain", () => {
  const [rent] = detectSeries(monthly("VENMO PAYMENT TO R ELLISON", 1850));
  const html = sheet({ series: rent });
  for (const jargon of ["recurring", "cadence", "periodicity", "series rule", "normalize"]) {
    assert.ok(!html.toLowerCase().includes(jargon), `the sheet says "${jargon}"`);
  }
});

test("the app wires the list, the series sheet and the sheet's line", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  // The list is on the spending page, under the card-payment notice.
  assert.match(app, /repeatingSectionHtml\(\)/);
  assert.match(app, /function repeatingSectionHtml/);
  // Detection runs on every parse, from the flows, so a transfer is not a bill.
  assert.match(app, /state\.series = detectSeries\(rows, \{ flowFor: \(row\) => flowForRow\(state\.flows, row\) \}\)/);
  // The sheet is handed the series it is about.
  assert.match(app, /series: draftSeries\(draft\)/);
  assert.match(app, /seriesRule: seriesRuleFor\(state\.decisions, row\)/);
  // Ticking one scope unticks the other: they are different promises.
  assert.match(app, /state\.sheetDraft\.scopeToSeries = false/);
  assert.match(app, /state\.sheetDraft\.scopeToMerchant = false/);
  // A series answer drops the one-off that would shadow it.
  assert.match(app, /setSeriesDecision\(next, series, \{ category: picked, hidden: draft\.hidden \}\)/);
  // The list's own taps are bound where the list is drawn.
  assert.match(app, /function bindRepeating\(\)/);
  assert.match(app, /bindRepeating\(\);/);
});

test("the app never offers the merchant answer as the series answer", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const open = app.slice(app.indexOf("function openSheet"), app.indexOf("function closeSheet"));
  // A charge that belongs to a series opens on the series, not on the merchant:
  // "every charge from Venmo" is almost never what the visitor means.
  assert.match(open, /const series = seriesForRow\(state\.series, row\)/);
  assert.match(open, /scopeToMerchant: !series && \(scopeToMerchant \|\| decision\.fromMerchant\)/);
  // And the series box is only pre-ticked when a series rule is filing it now.
  // A rule outlives the charge it was made on, so it is never saved by accident.
  assert.match(open, /scopeToSeries: Boolean\(series\) && \(decision\.fromSeries \|\| decision\.fromSeriesFlow\)/);
});
