"""Check that duplicate files already saved in IndexedDB are repaired on load."""

from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/opt/cursor/artifacts")
BASE_URL = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:8765/"

HEADER = "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit"
ROWS = [
    ("2026-03-02", "TRADER JOE'S #512", "Merchandise", "56.90"),
    ("2026-03-11", "SHELL OIL 57443", "Gas/Automotive", "48.12"),
    ("2026-03-28", "DRAGON SUSHI", "Dining", "40.94"),
    ("2026-03-31", "APPLE.COM/BILL", "Other Services", "20.17"),
    ("2026-03-31", "USPS PO 3401450106", "Merchandise", "16.24"),
]


def csv_text(last4="4412"):
    lines = [HEADER]
    for date, description, category, amount in ROWS:
        lines.append(f"{date},{date},{last4},{description},{category},{amount},")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    text = csv_text()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(BASE_URL, wait_until="load")
        page.wait_for_selector("#get-started")

        # Seed the same statement twice under two names, as the old app would.
        page.evaluate(
            """async ([text]) => {
              const enc = new TextEncoder();
              const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
              const files = [
                { name: '2026-03-31_transaction_download.csv', b64: b64(enc.encode(text)) },
                { name: 'Quicksilver 2026-03.csv', b64: b64(enc.encode(text)) },
              ];
              await new Promise((resolve, reject) => {
                const req = indexedDB.open('budget-statement-memory', 1);
                req.onupgradeneeded = () => {
                  const db = req.result;
                  if (!db.objectStoreNames.contains('bundle')) db.createObjectStore('bundle');
                };
                req.onsuccess = () => {
                  const db = req.result;
                  const tx = db.transaction('bundle', 'readwrite');
                  tx.objectStore('bundle').put({ files, maps: {}, revision: 1 }, 'current');
                  tx.oncomplete = () => resolve();
                  tx.onerror = () => reject(tx.error);
                };
                req.onerror = () => reject(req.error);
              });
            }""",
            [text],
        )

        page.reload(wait_until="load")
        page.wait_for_selector(".filter-caption, .statement-card", timeout=20000)
        page.wait_for_timeout(900)
        print(f"caption after load: {page.locator('.filter-caption').inner_text()}")

        page.click('[data-page="Statements"]')
        page.wait_for_selector(".statement-table", state="attached")
        page.wait_for_timeout(400)
        page.screenshot(path=str(OUT / "repair-01-statements.png"), full_page=True)
        print("---- statements after load ----")
        print(page.locator("main.main").inner_text())
        print("---- end ----")

        stored = page.evaluate(
            """async () => {
              const bundle = await new Promise((resolve, reject) => {
                const req = indexedDB.open('budget-statement-memory', 1);
                req.onsuccess = () => {
                  const db = req.result;
                  const tx = db.transaction('bundle', 'readonly');
                  const get = tx.objectStore('bundle').get('current');
                  get.onsuccess = () => resolve(get.result);
                  get.onerror = () => reject(get.error);
                };
                req.onerror = () => reject(req.error);
              });
              return (bundle?.files || []).map((file) => file.name);
            }"""
        )
        print(f"stored files: {stored}")
        print(f"errors: {errors}")
        browser.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
