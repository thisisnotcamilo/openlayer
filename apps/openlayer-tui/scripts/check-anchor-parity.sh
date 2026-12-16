#!/usr/bin/env bash
# Anchor parity check: the Rust document and feedback modules against the web's own code.
#
# 1. Re-dumps every committed fixture with the web code into a temp dir and byte-compares the
#    result with the committed goldens. A difference means the web's block model, anchor
#    resolution, or feedback export changed: regenerate with `--write`, then make Rust match.
# 2. Runs the parity cargo test against the committed goldens. When the private OD-97 export is
#    present under $OPENLAYER_TUI_CORPUS, its goldens are dumped to the temp dir and checked too.
#
# Usage: check-anchor-parity.sh [--write]
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/anchor-parity/dump-goldens.tsx"
parity="$repo_root/packages/openlayer-client-rs/tests/parity"
fixtures="$parity/fixtures"
committed="$parity/goldens"
corpus_task="${OPENLAYER_TUI_CORPUS:-$HOME/.openlayer/tui-corpus}/od-97"

command -v bun >/dev/null || { echo "check-anchor-parity: bun is required" >&2; exit 1; }
command -v cargo >/dev/null || { echo "check-anchor-parity: cargo is required" >&2; exit 1; }

dump_all() {
	local out="$1"
	bun "$dumper" blocks "$out" "$fixtures"/*.md
	bun "$dumper" blocks "$out/classes" "$fixtures"/classes/*.md
	bun "$dumper" anchors "$fixtures/anchors/anchors.json" "$out/anchors.json"
	bun "$dumper" feedback "$fixtures/feedback/feedback.json" "$out"
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
log="$tmp/dump.log"

if [[ "${1:-}" == "--write" ]]; then
	rm -rf "$committed"
	dump_all "$committed" >"$log" 2>&1 || { cat "$log" >&2; exit 1; }
	echo "check-anchor-parity: goldens written to $committed"
	exit 0
fi

dump_all "$tmp/goldens" >"$log" 2>&1 || { cat "$log" >&2; exit 1; }
if ! diff -r "$committed" "$tmp/goldens" >"$tmp/diff.txt"; then
	cat "$tmp/diff.txt" >&2
	echo "check-anchor-parity: the web output no longer matches the committed goldens." >&2
	echo "Regenerate them with: apps/openlayer-tui/scripts/check-anchor-parity.sh --write" >&2
	echo "then make the Rust document and feedback modules match the new goldens." >&2
	exit 1
fi

cargo_env=()
if [[ -f "$corpus_task/artifacts.json" ]]; then
	corpus_goldens="$tmp/corpus"
	{
		bun "$dumper" blocks "$corpus_goldens/blocks" "$corpus_task"/files/*.md
		bun "$dumper" corpus-placements "$corpus_task" "$corpus_goldens/od-97-placements.json"
	} >"$log" 2>&1 || { cat "$log" >&2; exit 1; }
	cargo_env=(OPENLAYER_TUI_CORPUS_GOLDENS="$corpus_goldens")
fi

cd "$repo_root"
env ${cargo_env[@]+"${cargo_env[@]}"} CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" \
	cargo test --quiet -p openlayer-client --test anchor_parity >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-anchor-parity: ok"
