/**
 * Capture the Coverage section screenshots referenced in the PR description.
 * Usage: node scripts/capture_coverage_shots.mjs [baseUrl] [outDir]
 *
 * Needs a local static server for web/ (python3 -m http.server 8765 --directory web)
 * and playwright-core pointed at a Chrome binary.
 *
 * Three states are captured at each size: the sample folder as shipped, a
 * contrived folder with a hole, a card that stops early and a card that is
 * covered but quiet, and a three-year folder that makes the chart scroll.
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

/** Shared helpers, injected into the page before the model is built. */
/** Every other day between two dates, as ISO strings. */
function days(from, to, step = 2) {
  const out = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + step)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** One file for a card, dated every other day unless explicit dates are given. */
function file(card, from, to, dates) {
  const list = dates || days(from, to);
  return { name: `${card} ${from.slice(0, 7)}.csv`, card, dates: list, count: list.length };
}

/** Every other day, minus a deliberate silence, so the quiet heuristic fires. */
function lull(from, to, quietFrom, quietTo) {
  return days(from, to).filter((day) => day < quietFrom || day > quietTo);
}

/**
 * Build a model in the page from plain data and repaint the Coverage block.
 *
 * The data crosses the boundary as JSON rather than as source: the app ships a
 * strict CSP with no 'unsafe-eval', so a page-side `new Function` is refused.
 */
async function paint(page, files) {
  const model = await page.evaluate(async (fileList) => {
    const { buildCoverageModel } = await import("./js/coverage.js");
    const { mountCoverage, statusTone } = await import("./js/coverage_view.js");
    const built = buildCoverageModel({ files: fileList });

    // The markup is normally built by app.js, so repaint the whole block.
    const section = document.querySelector(".coverage");
    section.querySelector(".coverage-summary").textContent = built.summary;
    section.querySelector(".coverage-status").innerHTML = built.cards
      .map(
        (card) => `<li class="coverage-status-row ${statusTone(card.status)}">
          <span class="coverage-dot" style="background:${card.color}"></span>
          <span class="coverage-card">${card.name}</span>
          <span class="coverage-verdict">${card.status.label}</span>
        </li>`,
      )
      .join("");
    const chart = section.querySelector("#coverage-chart");
    chart.innerHTML = "";
    mountCoverage(chart, built);
    return { summary: built.summary, cards: built.cards.map((c) => c.name) };
  }, files);
  await page.waitForTimeout(500);
  return model;
}

/** A hole, a card that stops early, and a card that is covered but quiet. */
async function withGap(page) {
  return paint(page, [
    // Complete all year.
    file("Amex Gold", "2026-01-03", "2026-03-30"),
    file("Amex Gold", "2026-04-01", "2026-06-29"),
    file("Amex Gold", "2026-07-01", "2026-09-29"),
    file("Amex Gold", "2026-10-01", "2026-12-28"),
    // Stops in May, so it ends early: a red-hatched tail.
    file("Journey", "2026-01-03", "2026-05-30"),
    // A hole from May to August: red hatch in the middle.
    file("Discover", "2026-01-03", "2026-04-28"),
    file("Discover", "2026-08-02", "2026-12-28"),
    // Covered all year, but quiet for three months: blank, not red.
    file("The Platinum Card From American Express", "2026-01-03", "2026-12-28",
      lull("2026-01-03", "2026-12-28", "2026-05-01", "2026-07-31")),
  ]);
}

/** Three calendar years, so the timeline is wider than the two-year cap. */
async function withThreeYears(page) {
  const files = [];
  for (const year of [2024, 2025, 2026]) {
    files.push(file("Amex Gold", `${year}-01-03`, `${year}-12-28`));
    // Journey's statements only start in July 2024: a red-hatched head.
    if (year > 2024) files.push(file("Journey", `${year}-01-03`, `${year}-12-28`));
    // Discover has a hole every year, so red shows up mid-timeline too.
    files.push(file("Discover", `${year}-01-03`, `${year}-04-28`));
    files.push(file("Discover", `${year}-08-02`, `${year}-12-28`));
  }
  files.push(file("Journey", "2024-07-01", "2024-12-28"));
  // One blank quiet stretch near the scrolled end, beside a red-hatched tail.
  files.push(file("The Platinum Card From American Express", "2024-01-03", "2026-12-28",
    lull("2024-01-03", "2026-12-28", "2026-10-01", "2026-11-05")));
  return paint(page, files);
}

/** Hover the first red stretch, so the tooltip lands in the shot. */
async function withMissingTooltip(page) {
  const target = page.locator(".coverage-seg.missing").first();
  if (!(await target.count())) return false;
  await target.hover();
  await page.waitForTimeout(300);
  return true;
}

/** Hover the blank "no spending" stretch, to show what it means. */
async function withQuietTooltip(page) {
  const target = page.locator(".coverage-seg.quiet").first();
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

  // A hole, an early stop and a quiet stretch, so every stretch kind shows.
  await withGap(page);
  await page.locator(".coverage").screenshot({ path: `${OUT}/coverage-gap-${size.name}.png` });

  // The same, with a red stretch's tooltip open.
  if (await withMissingTooltip(page)) {
    await page.locator(".coverage").screenshot({ path: `${OUT}/coverage-tooltip-${size.name}.png` });
  }

  // And with the blank "no spending" stretch's tooltip open.
  if (await withQuietTooltip(page)) {
    await page.locator(".coverage").screenshot({ path: `${OUT}/coverage-quiet-tooltip-${size.name}.png` });
  }

  // Three years: wider than the cap, so the chart scrolls and opens at the end.
  await withThreeYears(page);
  await page.locator(".coverage").screenshot({ path: `${OUT}/coverage-scroll-${size.name}.png` });

  // The same chart scrolled back to the start, to show the ticks move with it.
  await page.evaluate(() => {
    document.querySelector(".coverage-scroll").scrollLeft = 0;
  });
  await page.waitForTimeout(250);
  await page.locator(".coverage").screenshot({ path: `${OUT}/coverage-scroll-start-${size.name}.png` });

  await ctx.close();
}

await browser.close();
if (errors.length) {
  console.error("Page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Screenshots written to ${OUT}`);
}
