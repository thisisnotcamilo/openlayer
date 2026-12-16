#!/usr/bin/env bash
# Board parity check: the Rust board module against the web's own code (ADR-54).
#
# 1. Re-dumps the RPI ranking and columns and the goldens with the web code and byte-compares
#    them with the committed ones. A difference means the web changed its labels or rules:
#    regenerate with `--write`, then make Rust match.
# 2. Runs the board unit tests, which compile in the ranking and read the goldens.
#
# Usage: check-board-parity.sh [--write]
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/board-parity/dump-goldens.ts"
rpi="$repo_root/packages/openlayer-client-rs/src/board/rpi.json"
goldens="$repo_root/packages/openlayer-client-rs/tests/parity/board/goldens.json"

command -v bun >/dev/null || { echo "check-board-parity: bun is required" >&2; exit 1; }
command -v cargo >/dev/null || { echo "check-board-parity: cargo is required" >&2; exit 1; }

if [[ "${1:-}" == "--write" ]]; then
	mkdir -p "$(dirname "$rpi")" "$(dirname "$goldens")"
	bun "$dumper" "$rpi" "$goldens" >/dev/null
	echo "check-board-parity: ranking and goldens written"
	exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
bun "$dumper" "$tmp/rpi.json" "$tmp/goldens.json" >"$tmp/dump.log" 2>&1 || { cat "$tmp/dump.log" >&2; exit 1; }
for pair in "rpi.json:$rpi" "goldens.json:$goldens"; do
	if ! cmp -s "$tmp/${pair%%:*}" "${pair#*:}"; then
		echo "check-board-parity: ${pair#*:} differs from the web's code; run with --write, then make Rust match" >&2
		diff -u "${pair#*:}" "$tmp/${pair%%:*}" >&2 || true
		exit 1
	fi
done

cd "$repo_root"
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" cargo test -q -p openlayer-client --lib board:: >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-board-parity: ok"
