#!/bin/bash

# Script to generate every app icon and favicon from openlayer-icon.svg
# Requires: ImageMagick (brew install imagemagick), librsvg (brew install librsvg) and uv (brew install uv)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
MASTER_SVG="${SCRIPT_DIR}/openlayer-icon.svg"
# Downscaling the master blurs the bars together at 16 and 32 px, so those sizes use pixel-aligned art.
SMALL_16_SVG="${SCRIPT_DIR}/openlayer-icon-16.svg"
SMALL_32_SVG="${SCRIPT_DIR}/openlayer-icon-32.svg"
SOURCE_ICON="${SCRIPT_DIR}/openlayer.png"
OUTPUT_DIR="${SCRIPT_DIR}/icons"

if ! command -v uv &> /dev/null; then
    echo "Error: uv is not installed. Install it with: brew install uv"
    exit 1
fi

if ! command -v rsvg-convert &> /dev/null; then
    echo "Error: librsvg is not installed. Install it with: brew install librsvg"
    exit 1
fi

# Check if ImageMagick is installed
if ! command -v convert &> /dev/null; then
    echo "Error: ImageMagick is not installed. Install it with: brew install imagemagick"
    exit 1
fi

# Create output directory if it doesn't exist
mkdir -p "$OUTPUT_DIR"

TEMP_DIR=$(mktemp -d)
trap 'rm -rf "$TEMP_DIR"' EXIT
SMALL_16="$TEMP_DIR/small-16.png"
SMALL_32="$TEMP_DIR/small-32.png"

echo "Rendering $MASTER_SVG..."
rsvg-convert -w 1024 -h 1024 "$MASTER_SVG" -o "$SOURCE_ICON"
rsvg-convert -w 16 -h 16 "$SMALL_16_SVG" -o "$SMALL_16"
rsvg-convert -w 32 -h 32 "$SMALL_32_SVG" -o "$SMALL_32"

echo "Generating Tauri icons from $SOURCE_ICON..."

# Generate PNG icons at various sizes (ensure RGBA format with -type TrueColorAlpha)
echo "Generating PNG icons..."
convert "$SMALL_32" -type TrueColorAlpha PNG32:"$OUTPUT_DIR/32x32.png"
convert "$SOURCE_ICON" -resize 128x128 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/128x128.png"
convert "$SOURCE_ICON" -resize 256x256 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/128x128@2x.png"
convert "$SOURCE_ICON" -resize 512x512 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/icon.png"

# Generate Windows Store icons (ensure RGBA format)
echo "Generating Windows Store icons..."
convert "$SOURCE_ICON" -resize 30x30 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square30x30Logo.png"
convert "$SOURCE_ICON" -resize 44x44 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square44x44Logo.png"
convert "$SOURCE_ICON" -resize 71x71 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square71x71Logo.png"
convert "$SOURCE_ICON" -resize 89x89 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square89x89Logo.png"
convert "$SOURCE_ICON" -resize 107x107 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square107x107Logo.png"
convert "$SOURCE_ICON" -resize 142x142 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square142x142Logo.png"
convert "$SOURCE_ICON" -resize 150x150 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square150x150Logo.png"
convert "$SOURCE_ICON" -resize 284x284 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square284x284Logo.png"
convert "$SOURCE_ICON" -resize 310x310 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/Square310x310Logo.png"
convert "$SOURCE_ICON" -resize 50x50 -type TrueColorAlpha PNG32:"$OUTPUT_DIR/StoreLogo.png"

# Generate ICO file (Windows icon)
echo "Generating Windows ICO file..."
for size in 256 128 64 48; do
    convert "$SOURCE_ICON" -resize "${size}x${size}" -type TrueColorAlpha PNG32:"$TEMP_DIR/ico-$size.png"
done
# Pillow stores each entry as PNG; ImageMagick 7 stores BMP entries and triples the favicon size.
uv run --quiet --with 'pillow>=11' python -I -c '
import sys
from PIL import Image
images = [Image.open(path).convert("RGBA") for path in sys.argv[2:]]
images[0].save(sys.argv[1], format="ICO", sizes=[image.size for image in images], append_images=images[1:])
' "$OUTPUT_DIR/icon.ico" "$TEMP_DIR/ico-256.png" "$TEMP_DIR/ico-128.png" "$TEMP_DIR/ico-64.png" "$TEMP_DIR/ico-48.png" "$SMALL_32" "$SMALL_16"

# Generate ICNS file (macOS icon)
echo "Generating macOS ICNS file..."
# Generate all required sizes for ICNS (ensure RGBA format)
convert "$SMALL_16" -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_16x16.png"
convert "$SMALL_32" -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_16x16@2x.png"
convert "$SMALL_32" -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_32x32.png"
convert "$SOURCE_ICON" -resize 64x64 -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_32x32@2x.png"
convert "$SOURCE_ICON" -resize 128x128 -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_128x128.png"
convert "$SOURCE_ICON" -resize 256x256 -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_128x128@2x.png"
convert "$SOURCE_ICON" -resize 256x256 -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_256x256.png"
convert "$SOURCE_ICON" -resize 512x512 -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_256x256@2x.png"
convert "$SOURCE_ICON" -resize 512x512 -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_512x512.png"
convert "$SOURCE_ICON" -resize 1024x1024 -type TrueColorAlpha PNG32:"$TEMP_DIR/icon_512x512@2x.png"

# Use iconutil to create ICNS file (macOS only)
if command -v iconutil &> /dev/null; then
    # Create iconset directory
    ICONSET_DIR="$TEMP_DIR/icon.iconset"
    mkdir -p "$ICONSET_DIR"

    # Move files to iconset with correct names
    cp "$TEMP_DIR/icon_16x16.png" "$ICONSET_DIR/icon_16x16.png"
    cp "$TEMP_DIR/icon_16x16@2x.png" "$ICONSET_DIR/icon_16x16@2x.png"
    cp "$TEMP_DIR/icon_32x32.png" "$ICONSET_DIR/icon_32x32.png"
    cp "$TEMP_DIR/icon_32x32@2x.png" "$ICONSET_DIR/icon_32x32@2x.png"
    cp "$TEMP_DIR/icon_128x128.png" "$ICONSET_DIR/icon_128x128.png"
    cp "$TEMP_DIR/icon_128x128@2x.png" "$ICONSET_DIR/icon_128x128@2x.png"
    cp "$TEMP_DIR/icon_256x256.png" "$ICONSET_DIR/icon_256x256.png"
    cp "$TEMP_DIR/icon_256x256@2x.png" "$ICONSET_DIR/icon_256x256@2x.png"
    cp "$TEMP_DIR/icon_512x512.png" "$ICONSET_DIR/icon_512x512.png"
    cp "$TEMP_DIR/icon_512x512@2x.png" "$ICONSET_DIR/icon_512x512@2x.png"

    # Generate ICNS
    iconutil -c icns "$ICONSET_DIR" -o "$OUTPUT_DIR/icon.icns"
    echo "Generated ICNS file using iconutil"
else
    echo "Warning: iconutil not found (not on macOS?). Using png2icns fallback..."
    # Try png2icns as fallback
    if command -v png2icns &> /dev/null; then
        png2icns "$OUTPUT_DIR/icon.icns" "$TEMP_DIR/icon_16x16.png" "$TEMP_DIR/icon_32x32.png" "$TEMP_DIR/icon_128x128.png" "$TEMP_DIR/icon_256x256.png" "$TEMP_DIR/icon_512x512.png"
        echo "Generated ICNS file using png2icns"
    else
        echo "Error: Neither iconutil nor png2icns found. Cannot generate ICNS file."
        echo "   On macOS: iconutil should be available by default"
        echo "   On Linux: Install libicns with: sudo apt-get install libicns-utils"
    fi
fi

echo "Copying favicons and logos..."
cp "$OUTPUT_DIR/icon.ico" "$REPO_ROOT/apps/openlayer-ui/public/favicon.ico"
# The agent avatar crops to a circle, so it takes the full-bleed body without the macOS inset.
convert "$SOURCE_ICON" -crop 824x824+100+100 +repage -background black -flatten -resize 500x500 \
    -type TrueColor PNG24:"$REPO_ROOT/packages/ui/src/assets/openlayer-logo.png"

echo ""
echo "Icon generation complete."
echo "   Output directory: $OUTPUT_DIR"
echo ""
echo "Generated files:"
(cd "$OUTPUT_DIR" && shopt -s nullglob && ls -la -- *.png *.ico *.icns)
