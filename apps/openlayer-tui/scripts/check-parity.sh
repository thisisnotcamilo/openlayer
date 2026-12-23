#!/usr/bin/env bash
# Compares the committed goldens of openlayer-client with the web's own code: it dumps each set again
# with the web code and diffs it. A difference means the web changed: regenerate with `--write`, then
# make Rust match. `cargo test` replays the goldens against the Rust code.
#
# The private corpora are replayed here too when $OPENLAYER_TUI_CORPUS holds them, since their goldens
# stay out of git: the OD-97 export (anchor) and the sessions of transcript-parity/capture-sessions.sh.
#
# Usage: check-parity.sh [--write] [anchor|auto-advance|board|launch|model|slash-command|transcript]...
#        With no name, every set.
set -euo pipefail

all=(anchor auto-advance board launch model slash-command transcript)
write=false
names=()
for argument in "$@"; do
	if [[ "$argument" == "--write" ]]; then
		write=true
	elif [[ " ${all[*]} " == *" $argument "* ]]; then
		names+=("$argument")
	else
		echo "usage: check-parity.sh [--write] [$(IFS='|'; echo "${all[*]}")]..." >&2
		exit 2
	fi
done
[[ ${#names[@]} -gt 0 ]] || names=("${all[@]}")

scripts="$(cd "$(dirname "$0")" && pwd)"
crate="$(cd "$scripts/../../../packages/openlayer-client-rs" && pwd)"
corpus="${OPENLAYER_TUI_CORPUS:-$HOME/.openlayer/tui-corpus}"

# The slash-command dumper imports a web module that throws at load without a sync origin. Nothing is
# fetched from it, so the check needs no .env.
export VITE_PUBLIC_SYNC_ORIGIN=http://sync.invalid

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

run() { "$@" >"$tmp/log" 2>&1 || { cat "$tmp/log" >&2; exit 1; }; }

# What each set commits, relative to the crate. For the JSON sets, in the order of the dumper's arguments.
committed() {
	case "$1" in
		anchor) echo tests/parity/goldens ;;
		auto-advance) echo tests/parity/auto-advance/goldens.json ;;
		board) echo src/board/rpi.json tests/parity/board/goldens.json ;;
		launch) echo tests/parity/launch/goldens.json ;;
		model) echo src/models/bundled.json tests/parity/models/goldens.json ;;
		slash-command) echo src/commands/fallbacks.json tests/parity/slash-commands/goldens.json ;;
		transcript) echo tests/transcript-parity/goldens ;;
	esac
}

# Dumps one set into the directory $2, at the paths `committed` names.
dump() {
	local name="$1" out="$2" path files=()
	local fixtures="$crate/tests/parity/fixtures"
	for path in $(committed "$name"); do
		mkdir -p "$out/$(dirname "$path")"
		files+=("$out/$path")
	done
	case "$name" in
		anchor)
			local dumper="$scripts/anchor-parity/dump-goldens.tsx"
			run bun "$dumper" blocks "${files[0]}" "$fixtures"/*.md
			run bun "$dumper" blocks "${files[0]}/classes" "$fixtures"/classes/*.md
			run bun "$dumper" anchors "$fixtures/anchors/anchors.json" "${files[0]}/anchors.json"
			run bun "$dumper" feedback "$fixtures/feedback/feedback.json" "${files[0]}"
			;;
		transcript)
			run bun "$scripts/transcript-parity/dump-goldens.tsx" "${files[0]}" \
				"$crate"/tests/transcript-parity/fixtures/*.json
			;;
		*) run bun "$scripts/$name-parity/dump-goldens.ts" "${files[@]}" ;;
	esac
}

replay_corpus() {
	local captured="$corpus/transcripts/fixtures"
	export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
	case "$1" in
		anchor)
			[[ -f "$corpus/od-97/artifacts.json" ]] || return 0
			local dumper="$scripts/anchor-parity/dump-goldens.tsx"
			run bun "$dumper" blocks "$tmp/od-97/blocks" "$corpus"/od-97/files/*.md
			run bun "$dumper" corpus-placements "$corpus/od-97" "$tmp/od-97/od-97-placements.json"
			run env OPENLAYER_TUI_CORPUS_GOLDENS="$tmp/od-97" cargo test -q -p openlayer-client --test anchor_parity
			;;
		transcript)
			compgen -G "$captured/*.json" >/dev/null || return 0
			mkdir -p "$tmp/transcripts"
			ln -s "$captured" "$tmp/transcripts/fixtures"
			run bun "$scripts/transcript-parity/dump-goldens.tsx" "$tmp/transcripts/goldens" "$captured"/*.json
			run env OPENLAYER_TUI_TRANSCRIPT_CORPUS="$tmp/transcripts" \
				cargo test -q -p openlayer-client --test transcript_parity
			;;
	esac
}

cd "$crate"
stale=()
for name in "${names[@]}"; do
	dump "$name" "$tmp/dumped"
	for path in $(committed "$name"); do
		if [[ "$write" == true ]]; then
			rm -rf "${crate:?}/$path"
			mkdir -p "$(dirname "$path")"
			cp -R "$tmp/dumped/$path" "$path"
		elif ! diff -ru "$path" "$tmp/dumped/$path" >&2; then
			[[ " ${stale[*]-} " == *" $name "* ]] || stale+=("$name")
		fi
	done
	[[ "$write" == true ]] || replay_corpus "$name"
done

if [[ ${#stale[@]} -gt 0 ]]; then
	echo "check-parity: the web's code no longer matches the goldens of: ${stale[*]}" >&2
	echo "Regenerate them with: apps/openlayer-tui/scripts/check-parity.sh --write ${stale[*]}" >&2
	echo "then make packages/openlayer-client-rs match them." >&2
	exit 1
fi
if [[ "$write" == true ]]; then echo "check-parity: wrote ${names[*]}"; else echo "check-parity: ok, ${names[*]}"; fi
