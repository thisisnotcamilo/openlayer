#!/usr/bin/env bash
# The core crate must stay reusable by a non-terminal client (ADR-05).
set -euo pipefail
tree="$(cargo tree -p openlayer-client -e normal --prefix none)"
if offenders="$(grep -E '^(ratatui|crossterm)[ -]' <<<"$tree" | sort -u)"; then
	echo "openlayer-client depends on a terminal crate:" >&2
	echo "$offenders" >&2
	exit 1
fi
echo "openlayer-client has no terminal dependency."
