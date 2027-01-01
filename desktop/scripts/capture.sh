#!/usr/bin/env bash
# Design checks: builds the native part with the `capture` feature and has it draw the search box
# in each of its states (both themes; English, Chinese and Japanese), framed as the OS shows it,
# into desktop/native/target/capture/out/ (<theme>-<state>.png, in order in order.txt). Nothing is
# asked of a Folio server.
#
#   desktop/scripts/capture.sh                 on Linux: in an X window on Xvfb, drawn by Mesa's
#                                              software Vulkan (lavapipe)
#   desktop/scripts/capture.sh --windows       from WSL: on this machine's Windows side, off every
#                                              monitor (nothing shows on screen)
#   --sheets=PREFIX                            also lays them out on contact sheets,
#                                              PREFIX-light.png and PREFIX-dark.png (ImageMagick)
#
# On Linux it needs xvfb-run, Mesa's Vulkan drivers and ImageMagick. Chinese and Japanese are drawn
# with the fonts in FOLIO_CAPTURE_FONTS (a folder), else the system's.
set -euo pipefail
native="$(cd "$(dirname "${BASH_SOURCE[0]}")/../native" && pwd)"
platform=linux
prefix=""
for arg in "$@"; do
  case "$arg" in
    --windows) platform=windows ;;
    --sheets=*) prefix="${arg#--sheets=}" ;;
    *) echo "unknown argument $arg (try --windows, --sheets=PREFIX)" >&2; exit 2 ;;
  esac
done

out="$native/target/capture/out"
rm -rf "$out" && mkdir -p "$out"

if [[ "$platform" == windows ]]; then
  target=x86_64-pc-windows-gnu
  export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="${CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER:-x86_64-w64-mingw32-gcc}"
  (cd "$native" && cargo build --release --locked --target "$target" --features capture --target-dir target/capture)
  temp="$(cd /mnt/c && /mnt/c/Windows/System32/cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"
  work="$(wslpath -u "$temp")/folio-capture"
  rm -rf "$work" && mkdir -p "$work"
  cp "$native/target/capture/$target/release/folio.exe" "$work/folio-capture.exe"
  (cd "$work" && ./folio-capture.exe "--capture=$(wslpath -w "$work")\\out")
  cp "$work"/out/* "$out/"
else
  (cd "$native" && cargo build --release --locked --features capture --target-dir target/capture-linux)
  export VK_ICD_FILENAMES="${VK_ICD_FILENAMES:-/usr/share/vulkan/icd.d/lvp_icd.json}"
  xvfb-run -a -s "-screen 0 1600x1000x24" "$native/target/capture-linux/release/folio" "--capture=$out" 2> >(grep -v '^libEGL warning' >&2)
fi
echo "==> $out"

if [[ -n "$prefix" ]]; then
  mkdir -p "$(dirname "$prefix")"
  font="$native/assets/fonts/Inter-Medium.ttf"
  for theme in light dark; do
    files=()
    while read -r scene; do files+=("$out/$theme-$scene.png"); done < "$out/order.txt"
    if [[ "$theme" == light ]]; then background='#e4e6ea'; ink='#1c1e22'; else background='#0c0d10'; ink='#e9eaee'; fi
    # Each state at its real size, under its name, three to a row.
    montage -font "$font" -pointsize 20 -fill "$ink" -background "$background" -label '%t' "${files[@]}" \
      -tile 3x -geometry +20+18 "$prefix-$theme.png"
    echo "==> $prefix-$theme.png"
  done
fi
