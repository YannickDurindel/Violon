#!/usr/bin/env bash
# Installs Audiveris locally into tools/omr/vendor/ (no sudo). Idempotent.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
VER="${AUDIVERIS_VERSION:-5.11.0}"
DEB="Audiveris-${VER}-ubuntu24.04-x86_64.deb"
V="$HERE/vendor"
mkdir -p "$V/dl" "$V/root" "$V/tessdata"
if [ ! -x "$V/root/opt/audiveris/bin/Audiveris" ]; then
  [ -f "$V/dl/$DEB" ] || curl -fL -o "$V/dl/$DEB" "https://github.com/Audiveris/audiveris/releases/download/${VER}/${DEB}"
  dpkg-deb -x "$V/dl/$DEB" "$V/root"
fi
if [ ! -s "$V/tessdata/eng.traineddata" ]; then
  curl -fL -o "$V/tessdata/eng.traineddata" "https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata"
fi
echo "Audiveris: $V/root/opt/audiveris/bin/Audiveris"
echo "TESSDATA_PREFIX=$V/tessdata"
