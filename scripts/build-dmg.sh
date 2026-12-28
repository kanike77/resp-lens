#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

# 仅在分发构建里隐去 Rust 依赖路径中的本机用户名。
export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }--remap-path-prefix=$HOME=/builder"
./scripts/build-mac.sh
app="build/RESP Lens.app"
plist="$app/Contents/Info.plist"
version=$(plutil -extract CFBundleShortVersionString raw -o - "$plist")
test "$(plutil -extract CFBundleIdentifier raw -o - "$plist")" = app.resplens.desktop
test "$version" = "$(plutil -extract version raw -o - src-tauri/tauri.conf.json)"
exe="$app/Contents/MacOS/resp-lens"
test "$(lipo -archs "$exe")" = arm64
if LC_ALL=C grep -aFq "$HOME/" "$exe"; then
  echo "本机目录仍出现在可执行文件中，已停止打包。" >&2
  exit 1
fi

# 总是先生成并检查完整镜像，再替换 build 里的分发文件。
stage=$(mktemp -d "$PWD/build/.dmg.XXXXXXXX")
# 复制已签名的应用，不把开发机的文件扩展属性带入分发包。
mounted=false
cleanup() {
  if [[ "$mounted" == true ]]; then hdiutil detach "$stage/volume" -quiet || return 1; fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
cp -RX "$app" "$stage/RESP Lens.app"
name="RESP-Lens_${version}_macOS_arm64.dmg"
swift scripts/dmg-background.swift "$stage" "$version"
uvx --from 'dmgbuild==2.0.0' dmgbuild -s scripts/dmg-settings.py \
  -D "stage=$stage" "RESP Lens" "$stage/$name"
# Finder 属性可能改变复制后的签名校验结果，检查成品内的应用。
mkdir "$stage/volume"
hdiutil attach -verify -quiet -readonly -noautoopen -nobrowse -mountpoint "$stage/volume" "$stage/$name"
mounted=true
test "$(readlink "$stage/volume/Applications")" = /Applications
codesign --verify --deep --strict "$stage/volume/RESP Lens.app"
hdiutil detach "$stage/volume" -quiet
mounted=false
(cd "$stage" && shasum -a 256 "$name" > SHA256SUMS.txt)
mv -f "$stage/$name" "$stage/SHA256SUMS.txt" build/
printf '%s\n' "build/$name" "build/SHA256SUMS.txt"
