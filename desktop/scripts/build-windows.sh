#!/usr/bin/env bash
# Builds Folio for Windows into desktop/shell/dist/, on Linux (WSL) or, with NATIVE_EXE, on Windows
# (CI, in Git Bash):
#   Folio-Setup-<version>.exe   a per-user installer (no administrator rights needed)
#   win-unpacked/               the same app, unpacked
#
# 1. desktop/native: folio.exe (tray, search box), cross-built with the x86_64-pc-windows-gnu Rust
#    target and mingw-w64 (gpui's shaders are precompiled: no fxc.exe).
# 2. desktop/shell: the app window (Electron, "Folio Window.exe"), packaged with the native part
#    beside it by electron-builder (NSIS; on Linux it edits the exe's icon and version, and runs the
#    installer's 32-bit stub, through wine).
#
# Needs: rustup target add x86_64-pc-windows-gnu, mingw-w64, Node 26, and on Linux wine with wine32.
# NATIVE_EXE=<path> packages a folio.exe built already (CI builds it in a job of its own), instead
# of building it here; then only Node is needed (and wine, on Linux).
set -euo pipefail
desktop="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target=x86_64-pc-windows-gnu

version="$(bash "$desktop/scripts/version.sh")"

native_exe="${NATIVE_EXE:-$desktop/native/target/$target/release/folio.exe}"
if [[ -z "${NATIVE_EXE:-}" ]]; then
  echo "==> folio.exe $version"
  export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="${CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER:-x86_64-w64-mingw32-gcc}"
  (cd "$desktop/native" && cargo build --release --locked --target "$target")
else
  echo "==> folio.exe $version, built already: $native_exe"
fi

staged="$desktop/shell/build/native"
rm -rf "$staged"
mkdir -p "$staged"
cp "$native_exe" "$staged/folio.exe"
# The icon Windows notifications show beside the app's name.
cp "$desktop/native/assets/folio.png" "$staged/"

echo "==> the app window and the installer"
cd "$desktop/shell"
[[ -d node_modules ]] || ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund
npx electron-builder --win nsis --x64 --publish never

echo "==> $desktop/shell/dist"
ls -lh "$desktop/shell/dist/Folio-Setup-$version.exe"
