#!/usr/bin/env bash
# Repository invariants no compiler checks: toolchain versions, committed build output, dead code, and
# a migration for every schema change.
set -euo pipefail
cd "$(dirname "$0")/.."

bun scripts/check-bun-version.ts
bun scripts/check-zod-version.ts

ignored="$(git ls-files -i -c --exclude-standard)"
if [ -n "$ignored" ]; then
	echo "check-repo: tracked files match .gitignore:" >&2
	echo "$ignored" >&2
	exit 1
fi

bun run --cwd apps/openlayer-claude-code-plugin build --check
bun scripts/check-orphans.ts
bash scripts/check-migrations.sh
