#!/usr/bin/env bash
# Build the menu bar launcher. Re-run after editing launcher/main.swift or
# moving the checkout. Output is gitignored: it bakes in an absolute path.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD

APP_NAME="Design Tools"           # must match appName in main.swift
ICON_SRC="$ROOT/docs/logo.png"    # optional
BUNDLE_ID="local.designtools.launcher"

APP="$ROOT/$APP_NAME.app"
CONTENTS="$APP/Contents"
BUILD=$(mktemp -d); trap 'rm -rf "$BUILD"' EXIT

command -v swiftc >/dev/null || {
  echo "swiftc not found. Run: xcode-select --install" >&2; exit 1; }

echo "compiling launcher"
swiftc -O -sdk "$(xcrun --show-sdk-path --sdk macosx)" \
  -target "$(uname -m)-apple-macos13.0" \
  -o "$BUILD/launch" launcher/main.swift

# Removed, not overwritten: stale files from an older layout are exactly what
# makes a rebuild appear not to take.
rm -rf "$APP"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Resources"
mv "$BUILD/launch" "$CONTENTS/MacOS/launch"
chmod +x "$CONTENTS/MacOS/launch"

if [[ -f "$ICON_SRC" ]]; then
  echo "generating icon"
  ICONSET="$BUILD/AppIcon.iconset"; mkdir -p "$ICONSET"
  # The logo is wider than it is tall; -Z fits the long edge and -p pads the
  # rest out to a square (keeping alpha), so it lands in the icns undistorted.
  emit() { # emit <size> <outfile>
    sips -Z "$1" "$ICON_SRC" --out "$BUILD/fit.png" >/dev/null
    sips -p "$1" "$1" "$BUILD/fit.png" --out "$2" >/dev/null
  }
  for s in 16 32 128 256 512; do
    emit "$s"        "$ICONSET/icon_${s}x${s}.png"
    emit "$((s*2))"  "$ICONSET/icon_${s}x${s}@2x.png"
  done
  iconutil -c icns "$ICONSET" -o "$CONTENTS/Resources/AppIcon.icns"
fi

# LSUIElement keeps it out of the Dock and app switcher: this is a status item
# and nothing else. ProjectDirectory must match plistKey in main.swift.
cat > "$CONTENTS/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleExecutable</key><string>launch</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>ProjectDirectory</key><string>$ROOT</string>
</dict>
</plist>
PLIST

# Unsigned bundles are killed on arm64. This is "signed enough to run locally".
codesign --force --sign - --timestamp=none "$APP" >/dev/null 2>&1 \
  || echo "warning: ad-hoc codesign failed" >&2

touch "$APP"   # Finder caches icons per bundle path
echo "built $APP"
