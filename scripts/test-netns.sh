#!/usr/bin/env bash
# Runs hearthd against the real kernel queue inside a private user + network namespace.
# Needs unprivileged user namespaces, nft, curl and python3; no root.
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --release -q -p hearthd
BIN="$PWD/target/release/hearthd"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
echo "== core"
unshare -rn python3 tests/netns/core.py "$BIN" "$WORK/core"
echo "== edge cases"
unshare -rn python3 tests/netns/edge_cases.py "$BIN" "$WORK/edge"
