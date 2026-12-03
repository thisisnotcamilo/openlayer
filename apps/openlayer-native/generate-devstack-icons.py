#!/usr/bin/env -S uv run --script
#
# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow>=11.0.0"]
# ///

from colorsys import hsv_to_rgb
from pathlib import Path

from PIL import Image


ROOT = Path(__file__).parent
SOURCE = ROOT / "icons" / "icon.png"
OUTPUT = ROOT / "icons" / "devstack"
# The icon is black and white, so each stack gets its own body hue instead of a hue rotation.
STACK_HUES = (241, 286, 331, 31, 91, 151)


def to_rgb(hue: int, saturation: float, value: float) -> tuple[int, int, int]:
    return tuple(round(channel * 255) for channel in hsv_to_rgb(hue / 360, saturation, value))


def tint(image: Image.Image, hue: int) -> Image.Image:
    body = to_rgb(hue, 0.9, 0.4)
    bars = to_rgb(hue, 0.1, 1.0)
    pixels = []
    for red, _green, _blue, alpha in image.convert("RGBA").get_flattened_data():
        lightness = red / 255
        pixels.append((*[round(b + (w - b) * lightness) for b, w in zip(body, bars)], alpha))

    result = Image.new("RGBA", image.size)
    result.putdata(pixels)
    return result


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    source = Image.open(SOURCE)
    for index, hue in enumerate(STACK_HUES, start=1):
        tint(source, hue).save(OUTPUT / f"icon-{index}.png", optimize=True)


if __name__ == "__main__":
    main()
