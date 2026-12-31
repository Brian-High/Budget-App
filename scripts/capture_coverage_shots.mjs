/**
 * Capture the Coverage section screenshots referenced in the PR description.
 * Usage: node scripts/capture_coverage_shots.mjs [baseUrl] [outDir]
 *
 * Needs a local static server for web/ (python3 -m http.server 8765 --directory web)
 * and playwright-core pointed at a Chrome binary.
 *
 * Two states are captured at each size: the sample folder as shipped, and a
 * contrived folder with a hole in the middle and a card that stops early, so
 * the problem-row styling is visible.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const BASE = process.argv[2] || "http://localhost:8765/index.html";
const OUT = process.argv[3] || "/opt/cursor/artifacts";
const CHROME = process.env.CHROME_PATH || "/usr/local/bin/google-chrome";

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const SIZES = [
  { name: "mobile", width: 390, height: 844, scale: 2 },
  { name: "desktop", width: 1440, height: 900, scale: 1 },
];

const errors = [];

async function open(size) {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.scale,
  });
  const page = await ctx.newPage();
  page.on("pageerror", (err) => errors.push(`${size.name}: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`${size.name}: ${msg.text()}`);
  });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  return { ctx, page };
}

async function goStatements(page) {
  const btn = page.locator('[data-page="Statements"]').locator("visible=true");
  await btn.first().click();
  await page.waitForTimeout(900);
}

/** Replace the coverage model with one that has a hole and a card that stops early. */
async function withGap(page) {
  await page.evaluate(async () => {
    const { buildCoverageModel } = await import("./js/coverage.js");
    const { mountCoverage, statusTone } = await import("./js/coverage_view.js");

    // A card that spends twice a month, so a long silence is a real lull and
    // not just the ordinary seam between statements.
    const days = (from, to, step = 2) => {
      const out = [];
      for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + step)) {
        out.push(d.toISOString().slice(0, 10));
      }
      return out;
    };
    const monthly = (from, to) => {
      const out = [];
      const d = new Date(`${from}T00:00:00Z`);
      const stop = new Date(`${to}T00:00:00Z`);
      while (d <= stop) {
        out.push(d.toISOString().slice(0, 10));
        d.setUTCDate(d.getUTCDate() + 1);
      }
      return out;
    };
    const file = (card, from, to, dates = days(from, to)) => ({
      name: `${card} ${from.slice(0, 7)}.csv`,
      card,
      dates,
      count: dates.length,
    });
    // Every other day, except a deliberate three-month silence mid-year.
    const lull = (card, from, to, quietFrom, quietTo) =>
      days(from, to).filter((day) => day < quietFrom || day > quietTo);

    const model = buildCoverageModel({
      files: [
        // Amex is complete all year.
        file("Amex Gold", "2026-01-03", "2026-03-30"),
        file("Amex Gold", "2026-04-01", "2026-06-29"),
        file("Amex Gold", "2026-07-01", "2026-09-29"),
        file("Amex Gold", "2026-10-01", "2026-12-28"),
        // Journey stops in May, so it ends early.
        file("Journey", "2026-01-03", "2026-05-30"),
        // Discover has a hole from May to August.
        file("Discover", "2026-01-03", "2026-04-28"),
        file("Discover", "2026-08-02", "2026-12-28"),
        // Platinum is covered all year but goes quiet for three months.
        file("The Platinum Card From American Express", "2026-01-03", "2026-12-28",
          lull("Platinum", "2026-01-03", "2026-12-28", "2026-05-01", "2026-07-31")),
      ],
    });

    // The markup is normally built by app.js, so repaint the whole block.
    const section = document.querySelector(".coverage");
    section.querySelector(".coverage-summary").textContent = model.summary;
    const list = section.querySelector(".coverage-status");
    list.innerHTML = model.cards
      .map(
        (card) => `<li class="coverage-status-row ${statusTone(card.status)}">
          <span class="coverage-dot" style="background:${card.color || "#888"}"></span>
          <span class="coverage-card">${card.name}</span>
          <span class="coverage-verdict">${card.status.label}</span>
        </li>`,
      )
      .join("");
    const chart = section.querySelector("#coverage-chart");
    chart.innerHTML = "";
    mountCoverage(chart, model);
    window.__coverageModel = model;
  });
  await page.waitForTimeout(500);
}

/** Hover the first red stretch, so the tooltip lands in the shot. */
async function withMissingTooltip(page) {
  const target = page.locator('.coverage-seg.missing').first();
  if (!(await target.count())) return false;
  await target.hover();
  await page.waitForTimeout(300);
  return true;
}

for (const size of SIZES) {
  const { ctx, page } = await open(size);
  await page.click("#try-sample-landing");
  await page.waitForTimeout(2000);
  await goStatements(page);

  // Sample folder as shipped.
  await page.locator(".coverage").screenshot({ path: `${OUT}/coverage-${size.name}.png` });

  // Contrived gap + a card that stops early, so every problem row shows.
  await withGap(page);
  await page.locator(".coverage").screenshot({ path: `${OUT}/coverage-gap-${size.name}.png` });

  // The same, with a red stretch's tooltip open.
  if (await withMissingTooltip(page)) {
    await page.locator(".coverage").screenshot({ path: `${OUT}/coverage-tooltip-${size.name}.png` });
  }

  await ctx.close();
}

await browser.close();
if (errors.length) {
  console.error("Page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Screenshots written to ${OUT}`);
}
