#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
cargo test --workspace --exclude openlayer-render
# render_fidelity needs a release build, so test-rust-slow.sh runs it.
cargo test -p openlayer-render --lib
cd apps/openlayer-tui
bun test ./e2e ./scripts
