"""Capture Receipts documentation screenshots from the live site (en-US, UTC).

Run after deploying UI changes:
    python scripts/capture_screenshots.py https://receipts-check.vercel.app
"""

import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE_URL = (sys.argv[1] if len(sys.argv) > 1 else "https://receipts-check.vercel.app").rstrip("/")
OUT_DIR = Path(__file__).resolve().parent.parent / "docs" / "screenshots"

TARGETS = [
    ("home-desktop.png", "/", (1280, 900), True),
    ("home-mobile.png", "/", (375, 812), True),
    ("channels-desktop.png", "/channels", (1280, 900), False),
    ("receipt-desktop.png", "/r/rcpt_8458cfb732", (1280, 900), True),
    ("receipt-mobile.png", "/r/rcpt_8458cfb732", (375, 812), True),
]


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for filename, path, (width, height), full_page in TARGETS:
            ctx = browser.new_context(
                viewport={"width": width, "height": height},
                locale="en-US",
                timezone_id="UTC",
            )
            page = ctx.new_page()
            page.goto(f"{BASE_URL}{path}", wait_until="networkidle", timeout=45000)
            page.wait_for_timeout(500)
            page.screenshot(path=str(OUT_DIR / filename), full_page=full_page)
            ctx.close()
            print(f"saved {OUT_DIR / filename}")
        browser.close()


if __name__ == "__main__":
    main()
