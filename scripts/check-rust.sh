#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
# The workspace build turns on the core's `parity` feature, which hides its dead-code expectations. This
# one builds the core as the TUI ships it.
cargo clippy -p openlayer-tui -p openlayer-tui-app --all-targets -- -D warnings
bash packages/openlayer-client-rs/scripts/check-no-terminal-deps.sh
cargo deny check bans licenses
