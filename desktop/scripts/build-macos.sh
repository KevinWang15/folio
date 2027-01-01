#!/usr/bin/env bash
# Builds Folio for macOS, on a Mac (GitHub Actions' macos-latest, or your own), into desktop/out/:
#   Folio.app             the app, universal (Apple silicon and Intel)
#   Folio-<version>.dmg   the disk image people download, with Folio.app and a link to Applications
#
# Folio.app is the native part (desktop/native: the menu bar, the search box; LSUIElement, so no
# Dock icon of its own), with the app window nested in it:
#   Folio.app/Contents/MacOS/folio                              the native part (lipo of both archs)
#   Folio.app/Contents/Frameworks/Folio Window.app              the window (Electron, electron-builder)
#   Folio.app/Contents/Frameworks/Folio Window.app/Contents/MacOS/Folio Window
#
# Signing, inside out: electron-builder signs Folio Window.app (its frameworks, helpers and
# executable, hardened runtime, build/entitlements.mac.plist), then this signs Folio.app around it
# (hardened runtime), then the disk image.
# - MACOS_IDENTITY set ("Developer ID Application: <name> (<team>)", in a keychain on the search
#   list; MACOS_KEYCHAIN names that keychain if it isn't the login one): signed with it, then
#   notarized with notarytool (APPLE_ID, APPLE_APP_PASSWORD, APPLE_TEAM_ID) and stapled: the app,
#   then the disk image.
# - MACOS_IDENTITY unset: signed ad hoc (no identity, no hardened runtime, not notarized), for
#   trying a build: Gatekeeper blocks it until its quarantine is removed
#   (`xattr -dr com.apple.quarantine Folio.app`).
#
# Needs: Xcode (its command line tools and the Metal toolchain, for gpui's shaders), rustup targets
# aarch64-apple-darwin and x86_64-apple-darwin, Node 26.
set -euo pipefail
desktop="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$desktop/out"
version="$(bash "$desktop/scripts/version.sh")"

identity="${MACOS_IDENTITY:-}"
if [[ -n "$identity" ]]; then
  for name in APPLE_ID APPLE_APP_PASSWORD APPLE_TEAM_ID; do
    if [[ -z "${!name:-}" ]]; then
      echo "$name must be set to notarize a signed build" >&2
      exit 1
    fi
  done
fi
# codesign's --keychain, when the identity is in a keychain of its own (written for the bash 3.2
# macOS has, where an empty array is unset).
keychain=()
if [[ -n "${MACOS_KEYCHAIN:-}" ]]; then keychain=(--keychain "$MACOS_KEYCHAIN"); fi

rm -rf "$out"
mkdir -p "$out"

echo "==> folio $version, for Apple silicon and Intel"
(
  cd "$desktop/native"
  cargo build --release --locked --target aarch64-apple-darwin
  cargo build --release --locked --target x86_64-apple-darwin
)
lipo -create -output "$out/folio" \
  "$desktop/native/target/aarch64-apple-darwin/release/folio" \
  "$desktop/native/target/x86_64-apple-darwin/release/folio"

echo "==> the app window (Folio Window.app)"
cd "$desktop/shell"
[[ -d node_modules ]] || npm ci --no-audit --no-fund
builder=(npx electron-builder --mac --universal --publish never)
if [[ -n "$identity" ]]; then
  # electron-builder takes the identity's name without its kind.
  builder+=("-c.mac.identity=${identity#Developer ID Application: }")
  if [[ -n "${MACOS_KEYCHAIN:-}" ]]; then export CSC_KEYCHAIN="$MACOS_KEYCHAIN"; fi
else
  # Signed ad hoc below, with Folio.app, whole (electron-builder skips signing in pull requests).
  builder+=(-c.mac.identity=null)
fi
CSC_IDENTITY_AUTO_DISCOVERY=false "${builder[@]}"
window="$desktop/shell/dist/mac-universal/Folio Window.app"

echo "==> Folio.app"
app="$out/Folio.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources" "$contents/Frameworks"
mv "$out/folio" "$contents/MacOS/folio"
cp "$desktop/native/assets/folio.icns" "$contents/Resources/folio.icns"
ditto "$window" "$contents/Frameworks/Folio Window.app"
printf 'APPL????' > "$contents/PkgInfo"
# The native part runs on macOS 11, but the window is Electron 45, which needs macOS 13: Folio.app
# asks for what both parts need.
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Folio</string>
  <key>CFBundleExecutable</key><string>folio</string>
  <key>CFBundleIconFile</key><string>folio</string>
  <key>CFBundleIdentifier</key><string>io.github.kevinwang15.folio</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleLocalizations</key><array><string>en</string><string>zh-Hans</string><string>ja</string></array>
  <key>CFBundleName</key><string>Folio</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>io.github.kevinwang15.folio</string>
      <key>CFBundleURLSchemes</key><array><string>folio</string></array>
    </dict>
  </array>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
plutil -lint "$contents/Info.plist"

# Notarizes `$1` (a .zip or .dmg) and fails, with Apple's log, unless Apple accepts it.
notarize() {
  local result="$out/notarization.json"
  xcrun notarytool submit "$1" --apple-id "$APPLE_ID" --password "$APPLE_APP_PASSWORD" --team-id "$APPLE_TEAM_ID" \
    --wait --timeout 60m --output-format json > "$result" || true
  local status id
  status="$(plutil -extract status raw -o - "$result" 2>/dev/null || echo unknown)"
  id="$(plutil -extract id raw -o - "$result" 2>/dev/null || echo '')"
  echo "notarization of $(basename "$1"): $status"
  if [[ "$status" != "Accepted" ]]; then
    cat "$result" >&2
    if [[ -n "$id" ]]; then
      xcrun notarytool log "$id" --apple-id "$APPLE_ID" --password "$APPLE_APP_PASSWORD" --team-id "$APPLE_TEAM_ID" >&2
    fi
    exit 1
  fi
  rm -f "$result"
}

echo "==> signing"
if [[ -n "$identity" ]]; then
  codesign --force --timestamp --options runtime ${keychain[@]+"${keychain[@]}"} --sign "$identity" "$app"
else
  codesign --force --deep --sign - "$app"
fi
codesign --verify --deep --strict --verbose=2 "$app"

if [[ -n "$identity" ]]; then
  echo "==> notarizing Folio.app"
  ditto -c -k --keepParent "$app" "$out/Folio.zip"
  notarize "$out/Folio.zip"
  rm "$out/Folio.zip"
  xcrun stapler staple "$app"
  spctl --assess --type execute --verbose=2 "$app"
fi

echo "==> Folio-$version.dmg"
dmg="$out/Folio-$version.dmg"
staging="$out/dmg"
mkdir -p "$staging"
ditto "$app" "$staging/Folio.app"
ln -s /Applications "$staging/Applications"
hdiutil create -volname Folio -srcfolder "$staging" -fs HFS+ -format UDZO -ov "$dmg"
rm -rf "$staging"
if [[ -n "$identity" ]]; then
  codesign --force --timestamp ${keychain[@]+"${keychain[@]}"} --sign "$identity" "$dmg"
  notarize "$dmg"
  xcrun stapler staple "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
fi

echo "==> $out"
ls -lh "$dmg"
