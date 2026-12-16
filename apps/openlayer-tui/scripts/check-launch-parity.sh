#!/usr/bin/env bash
# Launch parity check: the Rust launch module's slugs and first sessions against the web's own code.
#
# 1. Re-dumps the golden with the web code and byte-compares it with the committed one. A
#    difference means the web's slug or first-session logic changed: regenerate with `--write`,
#    then make Rust match.
# 2. Runs the launch unit tests, which read the committed golden.
#
# Usage: check-launch-parity.sh [--write]
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/launch-parity/dump-goldens.ts"
committed="$repo_root/packages/openlayer-client-rs/tests/parity/launch/goldens.json"

command -v bun >/dev/null || { echo "check-launch-parity: bun is required" >&2; exit 1; }
command -v cargo >/dev/null || { echo "check-launch-parity: cargo is required" >&2; exit 1; }

if [[ "${1:-}" == "--write" ]]; then
	bun "$dumper" "$committed"
	echo "check-launch-parity: golden written to $committed"
	exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

bun "$dumper" "$tmp/goldens.json" >"$tmp/dump.log" 2>&1 || { cat "$tmp/dump.log" >&2; exit 1; }
if ! diff "$committed" "$tmp/goldens.json" >"$tmp/diff.txt"; then
	cat "$tmp/diff.txt" >&2
	echo "check-launch-parity: the web output no longer matches the committed golden." >&2
	echo "Regenerate it with: apps/openlayer-tui/scripts/check-launch-parity.sh --write" >&2
	echo "then make packages/openlayer-client-rs/src/sessions/launch.rs match it." >&2
	exit 1
fi

cd "$repo_root"
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" \
	cargo test --quiet -p openlayer-client --lib sessions::launch >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-launch-parity: ok"
