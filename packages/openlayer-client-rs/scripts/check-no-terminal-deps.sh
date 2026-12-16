#!/usr/bin/env bash
# The crate boundaries cargo-deny cannot express (ADR 0009, ADR 0012):
# - the core and the TUI's state machine depend on no terminal crate;
# - the state machine does not depend on tokio directly, so `update` cannot spawn or await;
# - the slice A binary links no render crate, so it stays within its cold start budget.
set -euo pipefail
status=0
for crate in openlayer-client openlayer-tui-app; do
	tree="$(cargo tree -p "$crate" -e normal --prefix none)"
	if offenders="$(grep -E '^(ratatui|crossterm|rustix|signal-hook|termios)[ -]' <<<"$tree" | sort -u)"; then
		echo "$crate depends on a terminal crate:" >&2
		echo "$offenders" >&2
		status=1
	fi
done
if cargo tree -p openlayer-tui-app -e normal --depth 1 --prefix none | grep -qE '^tokio '; then
	echo "openlayer-tui-app depends on tokio directly" >&2
	status=1
fi
if offenders="$(cargo tree -p openlayer-tui -e normal --prefix none |
	grep -E '^(openlayer-render|blitz-[a-z]+|vello[a-z_]*|anyrender[a-z_]*|merman|resvg) ' | sort -u)"; then
	echo "openlayer-tui links the render stack, which is slice B's:" >&2
	echo "$offenders" >&2
	status=1
fi
if [ "$status" -eq 0 ]; then
	echo "The core, the state machine, and the binary keep their crate boundaries."
fi
exit "$status"
