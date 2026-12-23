#!/usr/bin/env bash
# The Rust checks too slow for every push, and the advisories, which can fail with no change here.
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
cargo deny check advisories
cargo test --release -p openlayer-render --test render_fidelity
cargo build --quiet --release -p openlayer-tui
bun apps/openlayer-tui/e2e/budgets/run.ts
