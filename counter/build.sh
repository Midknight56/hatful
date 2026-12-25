#!/usr/bin/env bash
# Builds the counter to one .wasm file: web/vendor/counter.wasm
# Needs Rust with the wasm32-unknown-unknown target (https://rustup.rs). Run it from any folder.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"
cargo build --release --target wasm32-unknown-unknown --locked
target="${CARGO_TARGET_DIR:-$here/target}"
cp "$target/wasm32-unknown-unknown/release/hatful_counter.wasm" counter.wasm
mkdir -p ../web/vendor
cp "$target/wasm32-unknown-unknown/release/hatful_counter.wasm" ../web/vendor/counter.wasm
sha256sum ../web/vendor/counter.wasm
wc -c ../web/vendor/counter.wasm
