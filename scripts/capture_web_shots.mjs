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

async function go(page, name) {
  const btn = page.locator(`[data-page="${name}"]`).locator("visible=true");
  await btn.first().click();
  await page.waitForTimeout(900);
}

/** Bottom-to-top segment names per month, read from the rendered SVG. */
async function stackOrder(page) {
  return page.evaluate(() => {
    const byMonth = {};
    document.querySelectorAll("#monthly-chart rect[data-series]").forEach((rect) => {
      const y = Number(rect.getAttribute("y"));
      const h = Number(rect.getAttribute("height"));
      (byMonth[rect.dataset.month] ||= []).push({ series: rect.dataset.series, bottom: y + h });
    });
    const out = {};
    for (const [month, segs] of Object.entries(byMonth)) {
      out[month] = [...segs].sort((a, b) => b.bottom - a.bottom).map((seg) => seg.series);
    }
    return out;
  });
}

for (const size of SIZES) {
  const { ctx, page } = await open(size);
  await withSamples(page);

  // 1. Spend analyzer with the muted palette.
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/palette-analyzer-${size.name}.png` });

  // 2. Merchant tab.
  await page.click('[data-sa-tab="merchant"]');
  await page.waitForTimeout(500);
  await page.locator(".spend-analyzer").screenshot({ path: `${OUT}/palette-analyzer-merchant-${size.name}.png` });
  await page.click('[data-sa-tab="category"]');
  await page.waitForTimeout(400);

  // 3. Horizontal category bars + the stacked monthly chart with its legend.
  await page.locator("#charts-root").screenshot({ path: `${OUT}/palette-bars-and-stack-${size.name}.png` });

  // 4. The stacked chart on its own, showing the per-month order.
  const order = await stackOrder(page);
  const orderText = Object.entries(order)
    .slice(0, 4)
    .map(([month, names]) => `${month}: ${names.join(" > ")}`)
    .join("\n");
  console.log(`[${size.name}] stack bottom→top\n${orderText}`);
  await page.locator("#monthly-chart").screenshot({ path: `${OUT}/palette-stack-order-${size.name}.png` });

  // 5. Averages (horizontal bars + multi-series lines).
  await go(page, "Category averages");
  await page.locator("#charts-root").screenshot({ path: `${OUT}/palette-averages-${size.name}.png` });

  // 6. Card chart (grouped bars, avg + moving-average overlays).
  await go(page, "By card");
  await page.locator("#charts-root").screenshot({ path: `${OUT}/palette-card-${size.name}.png` });

  // 7. Raw labels, a different palette branch.
  await go(page, "By category");
  await page.selectOption("#cat-mode", "raw");
  await page.waitForTimeout(700);
  await page.locator("#charts-root").screenshot({ path: `${OUT}/palette-category-raw-${size.name}.png` });
  await page.selectOption("#cat-mode", "merchant");
  await page.waitForTimeout(500);

  await ctx.close();
}

await browser.close();
if (errors.length) {
  console.error("Page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Screenshots written to ${OUT}`);
}
