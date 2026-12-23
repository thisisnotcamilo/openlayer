#!/usr/bin/env bash
# Compares one Rust module of openlayer-client with the web's own code.
#
# 1. Dumps the module's committed JSON again with the web code and byte-compares it. A difference
#    means the web changed: regenerate with `--write`, then make Rust match.
# 2. Runs the module's unit tests, which read that JSON.
#
# Usage: check-parity.sh <auto-advance|board|launch|model|slash-command> [--write]
set -euo pipefail

name="${1:-}"
# `committed` is in the order of the dumper's arguments.
case "$name" in
	auto-advance)
		module="auto_advance"
		committed=(tests/parity/auto-advance/goldens.json)
		;;
	board)
		module="board"
		committed=(src/board/rpi.json tests/parity/board/goldens.json)
		;;
	launch)
		module="sessions::launch"
		committed=(tests/parity/launch/goldens.json)
		;;
	model)
		module="models"
		committed=(src/models/bundled.json tests/parity/models/goldens.json)
		;;
	slash-command)
		module="commands"
		committed=(src/commands/fallbacks.json tests/parity/slash-commands/goldens.json)
		;;
	*)
		echo "usage: check-parity.sh <auto-advance|board|launch|model|slash-command> [--write]" >&2
		exit 2
		;;
esac

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
dumper="$repo_root/apps/openlayer-tui/scripts/$name-parity/dump-goldens.ts"
committed=("${committed[@]/#/$repo_root/packages/openlayer-client-rs/}")

# The slash-command dumper imports a web module that throws at load without a sync origin. Nothing is
# fetched from it, so the check needs no .env.
export VITE_PUBLIC_SYNC_ORIGIN=http://sync.invalid

command -v bun >/dev/null || { echo "check-parity $name: bun is required" >&2; exit 1; }
command -v cargo >/dev/null || { echo "check-parity $name: cargo is required" >&2; exit 1; }

if [[ "${2:-}" == "--write" ]]; then
	for file in "${committed[@]}"; do mkdir -p "$(dirname "$file")"; done
	bun "$dumper" "${committed[@]}" >/dev/null
	printf "check-parity $name: wrote %s\n" "${committed[@]}"
	exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
dumped=()
for file in "${committed[@]}"; do dumped+=("$tmp/$(basename "$file")"); done
bun "$dumper" "${dumped[@]}" >"$tmp/dump.log" 2>&1 || { cat "$tmp/dump.log" >&2; exit 1; }
for i in "${!committed[@]}"; do
	if ! cmp -s "${dumped[$i]}" "${committed[$i]}"; then
		diff -u "${committed[$i]}" "${dumped[$i]}" >&2 || true
		echo "check-parity $name: ${committed[$i]} differs from the web's code." >&2
		echo "Regenerate it with: apps/openlayer-tui/scripts/check-parity.sh $name --write" >&2
		echo "then make the $module module of packages/openlayer-client-rs match it." >&2
		exit 1
	fi
done

cd "$repo_root"
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" cargo test -q -p openlayer-client --lib "${module}::" >"$tmp/test.log" 2>&1 \
	|| { cat "$tmp/test.log" >&2; exit 1; }
echo "check-parity $name: ok"
