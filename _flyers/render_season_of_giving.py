#!/usr/bin/env python3
"""Render the season-of-giving Instagram flyer and confirm the Venmo QR still scans."""

from __future__ import annotations

import subprocess
import time
from pathlib import Path

import cv2
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
FLYER_DIR = Path(__file__).resolve().parent
HTML = FLYER_DIR / "season-of-giving.html"
MARK = FLYER_DIR / "dirigo-mark.png"
OUT = ROOT / "assets" / "images" / "season-of-giving-instagram.png"
EXPECTED = "https://venmo.com/u/Dirigo-Racing"
WIDTH = 1080
HEIGHT = 1350


def knock_out_logo() -> None:
    source = Image.open(ROOT / "assets" / "images" / "dirigo-logo-white-min.png").convert("RGBA")
    for point in (
        (0, 0),
        (source.width - 1, 0),
        (0, source.height - 1),
        (source.width - 1, source.height - 1),
    ):
        ImageDraw.floodfill(source, point, (0, 0, 0, 0), thresh=28)
    source.save(MARK)


def render() -> None:
    shot = Path("/tmp/season-of-giving-2x.png")
    if shot.exists():
        shot.unlink()
    proc = subprocess.Popen(
        [
            "google-chrome",
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--hide-scrollbars",
            "--force-device-scale-factor=2",
            f"--window-size={WIDTH},{HEIGHT}",
            f"--screenshot={shot}",
            HTML.as_uri(),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    deadline = time.time() + 25
    while time.time() < deadline:
        if shot.exists() and shot.stat().st_size > 10_000:
            time.sleep(0.6)
            break
        if proc.poll() is not None:
            break
        time.sleep(0.2)
    if proc.poll() is None:
        proc.kill()
        proc.wait(timeout=5)
    if not shot.exists():
        raise SystemExit("Chrome did not write a screenshot")

    image = Image.open(shot).convert("RGB")
    if image.size != (WIDTH * 2, HEIGHT * 2):
        image = image.crop((0, 0, WIDTH * 2, HEIGHT * 2))
    image.resize((WIDTH, HEIGHT), Image.Resampling.BOX).save(OUT, "PNG", optimize=True)


def assert_qr() -> None:
    image = cv2.imread(str(OUT))
    if image is None:
        raise SystemExit(f"Could not read {OUT}")
    value, _points, _straight = cv2.QRCodeDetector().detectAndDecode(image)
    if value != EXPECTED:
        raise SystemExit(f"QR decoded {value!r}, expected {EXPECTED!r}")
    print(f"Wrote {OUT} ({OUT.stat().st_size} bytes)")
    print(f"QR decodes to {value}")


def main() -> None:
    knock_out_logo()
    render()
    assert_qr()


if __name__ == "__main__":
    main()
