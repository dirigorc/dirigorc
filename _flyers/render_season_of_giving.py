#!/usr/bin/env python3
"""Render the season-of-giving Instagram flyer and confirm the Venmo QR still scans.

Needs Pillow, OpenCV, and segno (`pip install segno`). The code is a new
error-correction-H symbol for the same Venmo profile. The Maine mark and pine
are drawn with the code's own squares, below the timing pattern, inside the
correction budget.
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
NAVY = (0, 26, 64)
# Version 6-H is 41 modules and has no alignment pattern in the middle,
# so the mark can sit in open data modules. "#" is a light square (the pine),
# "M" is a dark square (the state), "." is left as the real code.
MODULE_MARK = (
    ".......MM........",
    "......MMMMMMM....",
    ".....MMMMMMMMM...",
    "....MMMM#MMMMM...",
    "....MMM###MMMM...",
    "....MMMM#MMMMM...",
    "....MM#####MMM...",
    "....MMMM#MMMMM...",
    "...MM#######MM...",
    "...MMMM#MMMMMM...",
    "..MMM#######MMM..",
    ".MMMMMMMMMMMMMM..",
    "MMMMMMMMMMMMMMM..",
    "MMMMMMMMMMMMMM...",
    "MMMMMMMMMMMMM....",
    "MMMMMMMMMMM......",
    "MMMMMMMMM........",
    "MMMMMMM..........",
    "MMMMM............",
    "MMMM.............",
)
BORDER = 4
SCALE = 18
MASK = 4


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


def function_modules(modules: int) -> set[tuple[int, int]]:
    protected: set[tuple[int, int]] = set()

    def cover(row: int, col: int, height: int, width: int) -> None:
        for y in range(row, row + height):
            for x in range(col, col + width):
                protected.add((y, x))

    cover(0, 0, 8, 8)
    cover(0, modules - 8, 8, 8)
    cover(modules - 8, 0, 8, 8)
    for index in range(8, modules - 8):
        protected.add((6, index))
        protected.add((index, 6))
    # Version 6 alignment centers. Skip the three that sit on the finders.
    for row in (6, 34):
        for col in (6, 34):
            if (row < 9 and col < 9) or (row < 9 and col > modules - 10) or (row > modules - 10 and col < 9):
                continue
            cover(row - 2, col - 2, 5, 5)
    for index in range(9):
        protected.add((8, index))
        protected.add((index, 8))
    for index in range(modules - 8, modules):
        protected.add((8, index))
        protected.add((index, 8))
    protected.add((modules - 8, 8))
    return protected


def build_logo_qr() -> None:
    symbol = segno.make(EXPECTED, error="h", version=6, mask=MASK)
    matrix = [list(map(int, row)) for row in symbol.matrix]
    modules = len(matrix)
    if modules != 41:
        raise SystemExit(f"Expected a 41-module symbol, got {modules}")
    protected = function_modules(modules)
    mark_width = len(MODULE_MARK[0])
    if any(len(row) != mark_width for row in MODULE_MARK):
        raise SystemExit("The module mark is not rectangular")
    top = 9
    left = (modules - mark_width) // 2
    placed: dict[tuple[int, int], str] = {}
    for y, row in enumerate(MODULE_MARK):
        for x, cell in enumerate(row):
            placed[(top + y, left + x)] = cell
    for (row, col), cell in placed.items():
        if cell == "." or (row, col) in protected:
            continue
        matrix[row][col] = 0 if cell == "#" else 1
    for (row, col), cell in placed.items():
        if cell == ".":
            continue
        for y in range(row - 1, row + 2):
            for x in range(col - 1, col + 2):
                if placed.get((y, x), ".") != ".":
                    continue
                if (y, x) in protected or not (0 <= y < modules and 0 <= x < modules):
                    continue
                matrix[y][x] = 0

    canvas = modules + BORDER * 2
    image = Image.new("RGB", (canvas * SCALE, canvas * SCALE), (255, 255, 255))
    draw = ImageDraw.Draw(image)
    for row, cells in enumerate(matrix):
        for col, dark in enumerate(cells):
            if not dark:
                continue
            x = (col + BORDER) * SCALE
            y = (row + BORDER) * SCALE
            draw.rectangle((x, y, x + SCALE - 1, y + SCALE - 1), fill=NAVY)
    image.save(LOGO_QR, "PNG")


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
