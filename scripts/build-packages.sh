#!/usr/bin/env bash
# Builds dist/*.deb and dist/*.AppImage.
set -euo pipefail
cd "$(dirname "$0")/.."

TRIPLE=$(rustc -vV | sed -n 's/^host: //p')
echo "==> Testing"
cargo test --release -q -p hearth-proto -p hearthd

echo "==> Building service"
cargo build --release -p hearthd
mkdir -p app/src-tauri/binaries
cp target/release/hearthd "app/src-tauri/binaries/hearthd-$TRIPLE"
target/release/hearthd unit /usr/bin/hearthd > packaging/hearthd.service

echo "==> Building app and packages"
# linuxdeploy's bundled strip cannot read newer ELF sections; binaries are already stripped by cargo.
export NO_STRIP=true
(cd app/src-tauri && cargo tauri build --bundles deb,appimage)

mkdir -p dist
rm -f dist/*.deb dist/*.AppImage
V=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
cp "target/release/bundle/deb/Hearth_${V}_amd64.deb" dist/
cp "target/release/bundle/appimage/Hearth_${V}_amd64.AppImage" dist/
chmod +x dist/*.AppImage
echo "==> Done"
ls -lh dist
