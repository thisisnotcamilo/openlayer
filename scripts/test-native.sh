#!/usr/bin/env bash
# The desktop app's Rust crate, which is outside the root Cargo workspace. On Linux it needs the
# libraries apps/openlayer-native/linux/build.Dockerfile installs.
set -euo pipefail
cd "$(dirname "$0")/../apps/openlayer-native"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
# The app reads its environment from the login shell and assumes zsh when SHELL is unset, as in a container.
export SHELL="${SHELL:-/bin/bash}"
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
