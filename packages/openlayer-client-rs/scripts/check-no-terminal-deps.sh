#!/usr/bin/env bash
# The crate boundaries cargo-deny cannot express (ADR 0009, ADR 0012):
# - the core and the TUI's state machine depend on no terminal crate;
# - the state machine does not depend on tokio directly, so `update` cannot spawn or await;
# - the TUI process never runs the render stack (ADR 0015): the core and the state machine do
#   not link it, and the binary, which links it for its `render-worker` process, names
#   nothing in openlayer_render but its wire (`protocol`) and the worker's entry
#   (`worker::serve`).
set -euo pipefail
status=0
for crate in openlayer-client openlayer-tui-app; do
	tree="$(cargo tree -p "$crate" -e normal --prefix none)"
	if offenders="$(grep -E '^(ratatui|crossterm|rustix|signal-hook|termios)[ -]' <<<"$tree" | sort -u)"; then
		echo "$crate depends on a terminal crate:" >&2
		echo "$offenders" >&2
		status=1
	fi
	if offenders="$(grep -E '^(openlayer-render|blitz-[a-z]+|vello[a-z_]*|anyrender[a-z_]*|merman|resvg) ' <<<"$tree" | sort -u)"; then
		echo "$crate links the render stack, which only the render worker runs:" >&2
		echo "$offenders" >&2
		status=1
	fi
done
if cargo tree -p openlayer-tui-app -e normal --depth 1 --prefix none | grep -qE '^tokio '; then
	echo "openlayer-tui-app depends on tokio directly" >&2
	status=1
fi
if offenders="$(grep -rnE 'openlayer_render::' "$(dirname "$0")/../../../apps/openlayer-tui/src" |
	grep -vE ':[0-9]+:[[:space:]]*//' |
	grep -vE 'openlayer_render::(protocol|worker::serve)\b')"; then
	echo "the TUI process reaches into the render stack; only the render worker may run it:" >&2
	echo "$offenders" >&2
	status=1
fi
if [ "$status" -eq 0 ]; then
	echo "The core, the state machine, and the TUI process keep their crate boundaries."
fi
exit "$status"
