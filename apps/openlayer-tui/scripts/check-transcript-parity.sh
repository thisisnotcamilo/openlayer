#!/usr/bin/env bash
# Transcript parity check: the Rust session fold against the web's own code (ADR-44, criterion 4).
#
# 1. Re-dumps every committed fixture with the web code into a temp dir and byte-compares the
#    result with the committed goldens. A difference means the web's conversation rules changed:
#    regenerate with `--write`, then make Rust match.
# 2. Runs the parity cargo test against the committed goldens. When sessions captured by
#    `transcript-parity/capture-sessions.sh` are present under $OPENLAYER_TUI_CORPUS, their
#    goldens are dumped to the temp dir and checked too.
#
# Usage: check-transcript-parity.sh [--write]
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/transcript-parity/dump-goldens.tsx"
parity="$repo_root/packages/openlayer-client-rs/tests/transcript-parity"
committed="$parity/goldens"
captured="${OPENLAYER_TUI_CORPUS:-$HOME/.openlayer/tui-corpus}/transcripts/fixtures"

command -v bun >/dev/null || { echo "check-transcript-parity: bun is required" >&2; exit 1; }
command -v cargo >/dev/null || { echo "check-transcript-parity: cargo is required" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
log="$tmp/dump.log"

if [[ "${1:-}" == "--write" ]]; then
	rm -rf "$committed"
	bun "$dumper" "$committed" "$parity"/fixtures/*.json >"$log" 2>&1 || { cat "$log" >&2; exit 1; }
	echo "check-transcript-parity: goldens written to $committed"
	exit 0
fi

bun "$dumper" "$tmp/goldens" "$parity"/fixtures/*.json >"$log" 2>&1 || { cat "$log" >&2; exit 1; }
if ! diff -r "$committed" "$tmp/goldens" >"$tmp/diff.txt"; then
	cat "$tmp/diff.txt" >&2
	echo "check-transcript-parity: the web output no longer matches the committed goldens." >&2
	echo "Regenerate them with: apps/openlayer-tui/scripts/check-transcript-parity.sh --write" >&2
	echo "then make the Rust transcript fold match the new goldens." >&2
	exit 1
fi

cargo_env=()
if compgen -G "$captured/*.json" >/dev/null; then
	mkdir -p "$tmp/corpus"
	ln -s "$captured" "$tmp/corpus/fixtures"
	bun "$dumper" "$tmp/corpus/goldens" "$captured"/*.json >"$log" 2>&1 || { cat "$log" >&2; exit 1; }
	cargo_env=(OPENLAYER_TUI_TRANSCRIPT_CORPUS="$tmp/corpus")
fi

cd "$repo_root"
env ${cargo_env[@]+"${cargo_env[@]}"} CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" \
	cargo test --quiet -p openlayer-client --test transcript_parity >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-transcript-parity: ok"
