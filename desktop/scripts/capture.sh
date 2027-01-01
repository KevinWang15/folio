#!/usr/bin/env bash
# Design checks, from WSL: builds the native part with the `capture` feature, runs it on this
# machine's Windows side, where it draws the search box in each of its states (both themes;
# English, Chinese and Japanese) off every monitor, so nothing shows on screen, and copies the
# PNGs to desktop/native/target/capture/out/. With --sheet=FILE, also lays them out on one
# contact sheet (ImageMagick's montage). Nothing is asked of a Folio server.
set -euo pipefail
native="$(cd "$(dirname "${BASH_SOURCE[0]}")/../native" && pwd)"
sheet=""
for arg in "$@"; do
  case "$arg" in
    --sheet=*) sheet="${arg#--sheet=}" ;;
    *) echo "unknown argument $arg (try --sheet=FILE)" >&2; exit 2 ;;
  esac
done

target=x86_64-pc-windows-gnu
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="${CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER:-x86_64-w64-mingw32-gcc}"
(cd "$native" && cargo build --release --locked --target "$target" --features capture --target-dir target/capture)

temp="$(cd /mnt/c && /mnt/c/Windows/System32/cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"
work="$(wslpath -u "$temp")/folio-capture"
rm -rf "$work" && mkdir -p "$work"
cp "$native/target/capture/$target/release/folio.exe" "$work/folio-capture.exe"
(cd "$work" && ./folio-capture.exe "--capture=$(wslpath -w "$work")\\out")

out="$native/target/capture/out"
rm -rf "$out" && mkdir -p "$out"
cp "$work"/out/*.png "$out/"
echo "==> $out"

if [[ -n "$sheet" ]]; then
  mkdir -p "$(dirname "$sheet")"
  # Each state light then dark, two states to a row.
  files=()
  for light in "$out"/light-*.png; do
    files+=("$light" "$out/dark-${light##*/light-}")
  done
  montage -label '%t' "${files[@]}" -tile 4x -geometry 680x+12+12 -background '#2a2d33' -fill '#d8dbe0' -pointsize 15 \
    -title 'Folio search box' "$sheet"
  echo "==> $sheet"
fi
