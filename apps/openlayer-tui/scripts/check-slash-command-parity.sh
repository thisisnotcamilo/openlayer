#!/usr/bin/env bash
# Slash command parity check: the Rust commands module against the web's own code (ADR-48).
#
# 1. Re-dumps the fallback lists and the goldens with the web code and byte-compares them with
#    the committed ones. A difference means the web changed its lists or rules: regenerate with
#    `--write`, then make Rust match.
# 2. Runs the commands unit tests, which compile in the fallbacks and read the goldens.
#
# Usage: check-slash-command-parity.sh [--write]
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/slash-command-parity/dump-goldens.ts"
fallbacks="$repo_root/packages/openlayer-client-rs/src/commands/fallbacks.json"
goldens="$repo_root/packages/openlayer-client-rs/tests/parity/slash-commands/goldens.json"

command -v bun >/dev/null || { echo "check-slash-command-parity: bun is required" >&2; exit 1; }
command -v cargo >/dev/null || { echo "check-slash-command-parity: cargo is required" >&2; exit 1; }

if [[ "${1:-}" == "--write" ]]; then
	mkdir -p "$(dirname "$fallbacks")" "$(dirname "$goldens")"
	bun "$dumper" "$fallbacks" "$goldens"
	echo "check-slash-command-parity: fallbacks and goldens written"
	exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
bun "$dumper" "$tmp/fallbacks.json" "$tmp/goldens.json"
for pair in "fallbacks.json:$fallbacks" "goldens.json:$goldens"; do
	if ! cmp -s "$tmp/${pair%%:*}" "${pair#*:}"; then
		echo "check-slash-command-parity: ${pair#*:} differs from the web's code; run with --write, then make Rust match" >&2
		diff -u "${pair#*:}" "$tmp/${pair%%:*}" >&2 || true
		exit 1
	fi
done

CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" cargo test -q -p openlayer-client --lib commands:: >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-slash-command-parity: ok"
