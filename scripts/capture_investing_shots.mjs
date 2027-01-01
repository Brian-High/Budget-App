/**
 * Capture the screenshots referenced in the PR description, for the Investing
 * category. Usage: node scripts/capture_investing_shots.mjs [baseUrl] [outDir]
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

const errors = [];
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
});
const page = await ctx.newPage();
page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});

await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForTimeout(400);
// The landing page offers the sample directly, so this is the first-run path.
await page.click("#try-sample-landing");
await page.waitForTimeout(2500);

// 1. Cash flow with Invested: the tiles, the chart and the legend.
await page.click('[data-mode="cashflow"]');
await page.waitForTimeout(1200);
await page.locator(".cf-summary-card").first().screenshot({ path: `${OUT}/investing-cashflow-390.png` });

// The month detail, so the Invested group is visible.
await page.locator("[data-cf-month]").nth(11).click();
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/investing-cashflow-month-390.png`, fullPage: true });

// 2. Filters with the Investing switch, beside One-offs.
await page.click('[data-mode="spending"]');
await page.waitForTimeout(900);
await page.click("#filters-toggle");
await page.waitForTimeout(700);
await page.evaluate(() => {
  const row = document.querySelector('[data-category-toggle="Investing"]');
  if (row) row.closest(".cat-toggle").scrollIntoView({ block: "center" });
});
await page.waitForTimeout(400);
await page.locator("#filters-panel").screenshot({ path: `${OUT}/investing-filters-390.png` });
await page.click("#filters-close");
await page.waitForTimeout(500);

// 3. The edit sheet: Investing in the category list, and "This is investing".
await page.locator(".sa-month").last().click();
await page.waitForTimeout(700);
await page.locator('[data-sa-row="Rent"]').click();
await page.waitForTimeout(700);
await page.locator("[data-tx-open]").first().click();
await page.waitForTimeout(700);
await page.locator(".sheet").first().screenshot({ path: `${OUT}/investing-sheet-390.png` });

await ctx.close();
await browser.close();

if (errors.length) {
  console.error("Page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Screenshots written to ${OUT}`);
}
