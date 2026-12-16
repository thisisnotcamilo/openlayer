#!/usr/bin/env bash
# Auto-advance parity check: the Rust auto_advance module against the web's own code (ADR-54 pattern).
#
# 1. Re-dumps the goldens with the web code and byte-compares them with the committed ones. A
#    difference means the web changed its switches or rules: regenerate with `--write`, then make
#    Rust match.
# 2. Runs the auto_advance unit tests, which read the goldens.
#
# Usage: check-auto-advance-parity.sh [--write]
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/auto-advance-parity/dump-goldens.ts"
goldens="$repo_root/packages/openlayer-client-rs/tests/parity/auto-advance/goldens.json"

command -v bun >/dev/null || { echo "check-auto-advance-parity: bun is required" >&2; exit 1; }
command -v cargo >/dev/null || { echo "check-auto-advance-parity: cargo is required" >&2; exit 1; }

if [[ "${1:-}" == "--write" ]]; then
	mkdir -p "$(dirname "$goldens")"
	bun "$dumper" "$goldens" >/dev/null
	echo "check-auto-advance-parity: goldens written"
	exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
bun "$dumper" "$tmp/goldens.json" >"$tmp/dump.log" 2>&1 || { cat "$tmp/dump.log" >&2; exit 1; }
if ! cmp -s "$tmp/goldens.json" "$goldens"; then
	echo "check-auto-advance-parity: $goldens differs from the web's code; run with --write, then make Rust match" >&2
	diff -u "$goldens" "$tmp/goldens.json" >&2 || true
	exit 1
fi

cd "$repo_root"
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" cargo test -q -p openlayer-client --lib auto_advance:: >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-auto-advance-parity: ok"
