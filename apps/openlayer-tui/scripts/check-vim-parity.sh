#!/usr/bin/env bash
# Vim parity check: the message editor against Neovim.
#
# 1. Types the keys of every case into `nvim` again and byte-compares the goldens with the
#    committed ones. A difference means the cases or the local Neovim changed: regenerate with
#    `--write`, then make Rust match. The goldens come from Neovim 0.9.5.
# 2. Runs the test that replays them through the editor. The test alone needs no Neovim, so CI
#    runs it with the crate's other tests.
#
# With `--fuzz` it compares that many random cases instead, and writes nothing.
#
# Usage: check-vim-parity.sh [--write | --fuzz <seed> <count>]
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/vim-parity/dump-goldens.ts"
goldens="$repo_root/apps/openlayer-tui/app/tests/vim-parity/goldens.json"

for tool in bun cargo nvim; do
	command -v "$tool" >/dev/null || { echo "check-vim-parity: $tool is required" >&2; exit 1; }
done

if [[ "${1:-}" == "--write" ]]; then
	mkdir -p "$(dirname "$goldens")"
	bun "$dumper" "$goldens"
	echo "check-vim-parity: goldens written"
	exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fuzz=()
if [[ "${1:-}" == "--fuzz" ]]; then
	fuzz=("${2:?--fuzz needs a seed}" "${3:?--fuzz needs a count}")
fi
bun "$dumper" "$tmp/goldens.json" ${fuzz[@]+"${fuzz[@]}"} >"$tmp/dump.log" 2>&1 || { cat "$tmp/dump.log" >&2; exit 1; }
if [[ ${#fuzz[@]} -eq 0 ]] && ! cmp -s "$tmp/goldens.json" "$goldens"; then
	echo "check-vim-parity: $goldens differs from nvim; run with --write, then make Rust match" >&2
	diff -u "$goldens" "$tmp/goldens.json" >&2 || true
	exit 1
fi

cd "$repo_root"
VIM_PARITY_GOLDENS="$tmp/goldens.json" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" \
	cargo test -q -p openlayer-tui-app --lib editor::parity >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-vim-parity: ok, $(grep -c '"keys"' "$tmp/goldens.json") cases"
