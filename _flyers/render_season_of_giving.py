#!/usr/bin/env python3
"""Render the season-of-giving Instagram flyer and confirm the Venmo QR still scans.

Needs Pillow, OpenCV, and segno (`pip install segno`). The code is a new
error-correction-H symbol for the same Venmo profile, with the Dirigo mark
in a module-aligned window at the center.
"""

from __future__ import annotations

import subprocess
import time
from pathlib import Path

import cv2
import segno
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
FLYER_DIR = Path(__file__).resolve().parent
HTML = FLYER_DIR / "season-of-giving.html"
MARK = FLYER_DIR / "dirigo-mark.png"
LOGO_QR = FLYER_DIR / "venmo-qr-logo.png"
OUT = ROOT / "assets" / "images" / "season-of-giving-instagram.png"
EXPECTED = "https://venmo.com/u/Dirigo-Racing"
WIDTH = 1080
HEIGHT = 1350
NAVY = (0, 26, 64, 255)
# Version 4-H is 33 modules. A 13-module window sits between the finders
# and the alignment pattern, and still leaves the symbol decodable.
CLEAR_MODULES = 13
BORDER = 4
SCALE = 20


def knock_out_background(path: Path, *, crop: bool) -> Image.Image:
    source = Image.open(path).convert("RGBA")
    for point in (
        (0, 0),
        (source.width - 1, 0),
        (0, source.height - 1),
        (source.width - 1, source.height - 1),
    ):
        ImageDraw.floodfill(source, point, (0, 0, 0, 0), thresh=28)
    if not crop:
        return source
    bbox = source.getbbox()
    if bbox is None:
        raise SystemExit(f"No artwork left in {path}")
    return source.crop(bbox)


def knock_out_logo() -> None:
    knock_out_background(ROOT / "assets" / "images" / "dirigo-logo-white-min.png", crop=False).save(MARK)


def build_logo_qr() -> None:
    symbol = segno.make(EXPECTED, error="h")
    matrix = symbol.matrix
    modules = len(matrix)
    if modules != 33:
        raise SystemExit(f"Expected a 33-module symbol, got {modules}")
    canvas = modules + BORDER * 2
    image = Image.new("RGBA", (canvas * SCALE, canvas * SCALE), (255, 255, 255, 255))
    draw = ImageDraw.Draw(image)
    origin = (modules - CLEAR_MODULES) // 2
    for row, cells in enumerate(matrix):
        for col, dark in enumerate(cells):
            if not dark:
                continue
            if origin <= row < origin + CLEAR_MODULES and origin <= col < origin + CLEAR_MODULES:
                continue
            x = (col + BORDER) * SCALE
            y = (row + BORDER) * SCALE
            draw.rectangle((x, y, x + SCALE - 1, y + SCALE - 1), fill=NAVY)

    logo = knock_out_background(ROOT / "assets" / "images" / "dirigo-logo.png", crop=True)
    window = CLEAR_MODULES * SCALE
    pad = SCALE
    left = (origin + BORDER) * SCALE
    top = (origin + BORDER) * SCALE
    avail = window - pad * 2
    fitted = min(avail / logo.width, avail / logo.height)
    size = (max(1, int(logo.width * fitted)), max(1, int(logo.height * fitted)))
    logo = logo.resize(size, Image.Resampling.LANCZOS)
    image.paste(logo, (left + (window - size[0]) // 2, top + (window - size[1]) // 2), logo)
    image.convert("RGB").save(LOGO_QR, "PNG")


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


def decode(path: Path) -> str:
    image = cv2.imread(str(path))
    if image is None:
        raise SystemExit(f"Could not read {path}")
    value, _points, _straight = cv2.QRCodeDetector().detectAndDecode(image)
    return value


def assert_qr() -> None:
    samples = [LOGO_QR, OUT]
    compressed = Path("/tmp/season-of-giving-instagram.jpg")
    flyer = Image.open(OUT).convert("RGB")
    flyer.save(compressed, "JPEG", quality=60)
    samples.append(compressed)
    # A phone photo of a post is softer and smaller than the file Seth uploads.
    phone = flyer.resize((864, 1080), Image.Resampling.BOX)
    phone = phone.filter(ImageFilter.GaussianBlur(0.6))
    phone_path = Path("/tmp/season-of-giving-phone.jpg")
    phone.save(phone_path, "JPEG", quality=50)
    samples.append(phone_path)

    for path in samples:
        value = decode(path)
        if value != EXPECTED:
            raise SystemExit(f"{path.name} decoded {value!r}, expected {EXPECTED!r}")
        print(f"{path.name} decodes to {value}")
    print(f"Wrote {OUT} ({OUT.stat().st_size} bytes)")


def main() -> None:
    knock_out_logo()
    build_logo_qr()
    render()
    assert_qr()


if __name__ == "__main__":
    main()
