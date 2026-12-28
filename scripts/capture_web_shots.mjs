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
  await page.click("#get-started");
  await page.click("#try-sample");
  await page.waitForTimeout(1600);
}

for (const size of SIZES) {
  const { ctx, page } = await open(size);
  await withSamples(page);

  // 1. Analyzer, default month selected, Category tab.
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/analyzer-${size.name}.png` });

  // 2. Merchant tab.
  await page.click('[data-sa-tab="merchant"]');
  await page.waitForTimeout(500);
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/analyzer-merchant-${size.name}.png` });

  // 3. A breakdown row expanded with its transactions.
  await page.click(".sa-row");
  await page.waitForTimeout(700);
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/analyzer-row-expanded-${size.name}.png` });

  // 4. A different month selected (Category tab).
  await page.click('[data-sa-tab="category"]');
  await page.waitForTimeout(400);
  await page.click('[data-sa-month="2026-07"]');
  await page.waitForTimeout(600);
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/analyzer-july-${size.name}.png` });

  // 5. YTD default on first load: the filter panel and the page caption.
  await page.click("[data-sa-accounts]").catch(() => {});
  await page.waitForTimeout(300);
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/analyzer-accounts-${size.name}.png` });
  const toggle = page.locator("#filters-toggle");
  if (await toggle.count() && (await toggle.first().isVisible())) {
    await toggle.first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/ytd-default-filters-${size.name}.png` });
    await page.locator("#filters-close").first().click();
    await page.waitForTimeout(300);
  } else {
    await page.locator(".sidebar").screenshot({ path: `${OUT}/ytd-default-filters-${size.name}.png` });
  }

  // 6. Bar-chart modes, all largest-first: totals, averages, raw labels.
  const go = async (name) => {
    const btn = page.locator(`[data-page="${name}"]`).locator("visible=true");
    await btn.first().click();
    await page.waitForTimeout(700);
  };
  await go("By category");
  await page.locator("#charts-root").screenshot({ path: `${OUT}/bars-category-${size.name}.png` });
  await page.selectOption("#cat-mode", "raw");
  await page.waitForTimeout(600);
  await page.locator("#charts-root").screenshot({ path: `${OUT}/bars-category-raw-${size.name}.png` });
  await page.selectOption("#cat-mode", "merchant");
  await page.waitForTimeout(500);

  await go("Category averages");
  await page.locator("#charts-root").screenshot({ path: `${OUT}/bars-averages-${size.name}.png` });

  // 7. Other tabs still work.
  await go("By card");
  await page.screenshot({ path: `${OUT}/card-tab-${size.name}.png` });

  await ctx.close();
}

await browser.close();
if (errors.length) {
  console.error("Page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Screenshots written to ${OUT}`);
}
