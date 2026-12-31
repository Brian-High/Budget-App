/**
 * Capture the screenshots referenced in the PR description.
 * Usage: node scripts/capture_web_shots.mjs [baseUrl] [outDir]
 *
 * Needs a local static server for web/ (python3 -m http.server 8765 --directory web)
 * and playwright-core pointed at a Chrome binary.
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

async function withSamples(page) {
  // The landing page offers the sample directly, so this is the first-run path.
  await page.click("#try-sample-landing");
  await page.waitForTimeout(2000);
}

async function go(page, name) {
  const btn = page.locator(`[data-page="${name}"]`).locator("visible=true");
  await btn.first().click();
  await page.waitForTimeout(900);
}

for (const size of SIZES) {
  const { ctx, page } = await open(size);
  await withSamples(page);

  // 1. Spend analyzer with the average line (Category tab).
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/avg-line-analyzer-${size.name}.png` });
  await page.locator(".sa-plot").screenshot({ path: `${OUT}/avg-line-chart-${size.name}.png` });

  // 2. Merchant tab still renders.
  await page.click('[data-sa-tab="merchant"]');
  await page.waitForTimeout(500);
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/avg-line-merchant-${size.name}.png` });
  await page.click('[data-sa-tab="category"]');
  await page.waitForTimeout(400);

  // 3. Horizontal category bars + the stacked monthly chart.
  await page.locator("#charts-root").screenshot({ path: `${OUT}/saturated-bars-and-stack-${size.name}.png` });
  await page.locator("#monthly-chart").screenshot({ path: `${OUT}/saturated-stack-${size.name}.png` });

  // 4. Averages (horizontal bars + multi-series lines). Captured before Cards
  // because that is the order the rail and the tabs use.
  await go(page, "Averages");
  await page.locator("#charts-root").screenshot({ path: `${OUT}/saturated-averages-${size.name}.png` });

  // 5. Card chart (grouped bars, avg + moving-average overlays).
  await go(page, "Cards");
  await page.locator("#charts-root").screenshot({ path: `${OUT}/saturated-card-${size.name}.png` });

  await ctx.close();
}

await browser.close();
if (errors.length) {
  console.error("Page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Screenshots written to ${OUT}`);
}
