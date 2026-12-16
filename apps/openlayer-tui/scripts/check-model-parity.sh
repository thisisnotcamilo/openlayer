#!/usr/bin/env bash
# Model parity check: the Rust models module against the web's own code (ADR-54 pattern).
#
# 1. Re-dumps the bundled model tables and the goldens with the web code and byte-compares
#    them with the committed ones. A difference means the web changed its models or rules:
#    regenerate with `--write`, then make Rust match.
# 2. Runs the models unit tests, which compile in the tables and read the goldens.
#
# Usage: check-model-parity.sh [--write]
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/model-parity/dump-goldens.ts"
bundled="$repo_root/packages/openlayer-client-rs/src/models/bundled.json"
goldens="$repo_root/packages/openlayer-client-rs/tests/parity/models/goldens.json"

command -v bun >/dev/null || { echo "check-model-parity: bun is required" >&2; exit 1; }
command -v cargo >/dev/null || { echo "check-model-parity: cargo is required" >&2; exit 1; }

if [[ "${1:-}" == "--write" ]]; then
	mkdir -p "$(dirname "$bundled")" "$(dirname "$goldens")"
	bun "$dumper" "$bundled" "$goldens" >/dev/null
	echo "check-model-parity: tables and goldens written"
	exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
bun "$dumper" "$tmp/bundled.json" "$tmp/goldens.json" >"$tmp/dump.log" 2>&1 || { cat "$tmp/dump.log" >&2; exit 1; }
for pair in "bundled.json:$bundled" "goldens.json:$goldens"; do
	if ! cmp -s "$tmp/${pair%%:*}" "${pair#*:}"; then
		echo "check-model-parity: ${pair#*:} differs from the web's code; run with --write, then make Rust match" >&2
		diff -u "${pair#*:}" "$tmp/${pair%%:*}" >&2 || true
		exit 1
	fi
done

cd "$repo_root"
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" cargo test -q -p openlayer-client --lib models:: >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-model-parity: ok"
