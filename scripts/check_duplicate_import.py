"""Headless check of the duplicated-transaction scenario at 390x844.

Serves the web app, loads two overlapping Capital One/Quicksilver exports, and
captures the Statements tab plus the March 2026 category drill-down.
"""

from __future__ import annotations

import sys
from datetime import date, timedelta
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/opt/cursor/artifacts")
LABEL = sys.argv[2] if len(sys.argv) > 2 else "after"
BASE_URL = sys.argv[3] if len(sys.argv) > 3 else "http://127.0.0.1:8765/"

HEADER = "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit"

MERCHANTS = [
    ("TRADER JOE'S #512", "Merchandise", "56.90"),
    ("NETFLIX.COM", "Other Services", "18.94"),
    ("COSTCO WHSE #441", "Merchandise", "142.30"),
    ("SHELL OIL 57443", "Gas/Automotive", "48.12"),
    ("CHIPOTLE 2210", "Dining", "15.90"),
    ("HOME DEPOT #1022", "Merchandise", "65.39"),
    ("SPOTIFY USA", "Other Services", "13.54"),
    ("WHOLEFDS MKT 102", "Merchandise", "88.40"),
]

# The rows Brian sees twice on the same date with the same amount.
BRIAN_REPEATS = [
    ("2026-03-28", "DRAGON SUSHI", "Restaurants", "40.94"),
    ("2026-03-31", "APPLE.COM/BILL", "Other Services", "20.17"),
    ("2026-03-31", "USPS PO 3401450106", "Merchandise", "16.24"),
]


def march_rows():
    rows = []
    day = date(2026, 2, 1)
    index = 0
    while day <= date(2026, 3, 31):
        description, category, amount = MERCHANTS[index % len(MERCHANTS)]
        rows.append((day.isoformat(), description, category, amount))
        if day.month == 3 and day.day % 3 == 0:
            extra = MERCHANTS[(index + 3) % len(MERCHANTS)]
            rows.append((day.isoformat(), extra[0], extra[1], extra[2]))
        day += timedelta(days=1)
        index += 1
    rows.extend(BRIAN_REPEATS)
    return rows


def csv_text(rows, last4="4412"):
    lines = [HEADER]
    for date_text, description, category, amount in rows:
        lines.append(f"{date_text},{date_text},{last4},{description},{category},{amount},")
    lines.append("")
    return "\n".join(lines)


def write_fixtures(directory: Path) -> tuple[Path, Path]:
    directory.mkdir(parents=True, exist_ok=True)
    quicksilver = directory / "Quicksilver 2026-03.csv"
    generic = directory / "2026-03-31_transaction_download.csv"
    text = csv_text(march_rows())
    quicksilver.write_text(text, encoding="utf-8")
    generic.write_text(text, encoding="utf-8")
    return quicksilver, generic


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    quicksilver, generic = write_fixtures(OUT / f"fixtures-{LABEL}")

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)

        page.goto(BASE_URL, wait_until="load")
        page.wait_for_selector("#get-started")
        page.click("#get-started")
        page.wait_for_selector("#statement-upload")
        page.set_input_files("#statement-upload", [str(quicksilver), str(generic)])
        page.wait_for_selector(".filter-caption", timeout=20000)
        page.wait_for_timeout(800)

        print(f"caption: {page.locator('.filter-caption').inner_text()}")
        page.screenshot(path=str(OUT / f"{LABEL}-01-category.png"))

        # Open the Restaurant drill-down for Mar 2026.
        clicked = page.evaluate(
            """() => {
              const target = [...document.querySelectorAll('[data-month][data-series]')]
                .find((el) => el.getAttribute('data-month') === '2026-03'
                  && el.getAttribute('data-series') === 'Restaurant');
              if (target) { target.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; }
              return false;
            }"""
        )
        print(f"drill click: {clicked}")
        page.wait_for_timeout(900)
        panel = page.locator(".tx-panel")
        if panel.count():
            text = panel.first.inner_text()
            print("---- drill panel ----")
            print(text)
            print("---- end ----")
            panel.first.screenshot(path=str(OUT / f"{LABEL}-02-drilldown.png"))
        page.screenshot(path=str(OUT / f"{LABEL}-03-drilldown-page.png"), full_page=True)

        page.click('[data-page="Statements"]')
        page.wait_for_selector(".statement-table", state="attached")
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT / f"{LABEL}-04-statements.png"), full_page=True)
        print("---- statements ----")
        print(page.locator("main.main").inner_text())
        print("---- end ----")

        print(f"errors: {errors}")

        # Partial overlap: a full-year export plus a two-month export whose
        # bytes differ but whose March rows repeat.
        page.click('[data-page="Statements"]')
        page.wait_for_selector(".statement-table", state="attached")
        page.click("#forget")
        page.wait_for_selector("#get-started")
        page.click("#get-started")
        page.wait_for_selector("#statement-upload")
        year_rows = march_rows()
        partial = [row for row in march_rows() if row[0] >= "2026-02-15"]
        year_path = OUT / f"fixtures-{LABEL}" / "Quicksilver 2026.csv"
        partial_path = OUT / f"fixtures-{LABEL}" / "Quicksilver Feb-Mar.csv"
        year_path.write_text(csv_text(year_rows), encoding="utf-8")
        partial_path.write_text(csv_text(partial), encoding="utf-8")
        page.set_input_files("#statement-upload", [str(year_path), str(partial_path)])
        page.wait_for_selector(".filter-caption", timeout=20000)
        page.wait_for_timeout(700)
        print(f"partial-overlap caption: {page.locator('.filter-caption').inner_text()}")
        page.click('[data-page="Statements"]')
        page.wait_for_selector(".statement-table", state="attached")
        page.wait_for_timeout(400)
        page.screenshot(path=str(OUT / f"{LABEL}-05-statements-overlap.png"), full_page=True)
        print("---- partial overlap statements ----")
        print(page.locator("main.main").inner_text())
        print("---- end ----")
        browser.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
