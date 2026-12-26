#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
target=aarch64-apple-darwin
cargo build --locked --release --target "$target" --manifest-path src-tauri/Cargo.toml
bundle="$PWD/build/RESP Lens.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
install -m 755 "$CARGO_TARGET_DIR/$target/release/resp-lens" "$bundle/Contents/MacOS/resp-lens"
install -m 644 scripts/Info.plist "$bundle/Contents/Info.plist"
# 随应用提供项目许可和第三方组件的署名、许可及源码位置。
install -m 644 LICENSE THIRD_PARTY_NOTICES.txt "$bundle/Contents/Resources/"
# 从同一张原图生成 Finder 和 Dock 各尺寸的普通及 Retina 图标。
iconset="$CARGO_TARGET_DIR/$target/release/AppIcon.iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" src-tauri/icons/icon.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" src-tauri/icons/icon.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$bundle/Contents/Resources/AppIcon.icns"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
printf '%s\n' "$bundle"
