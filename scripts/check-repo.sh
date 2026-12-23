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

# Turbo skips a workspace without a test script in silence. test:e2e and test:rust run the two excepted here.
for workspace in $(git ls-files '*.test.*' '*.spec.*' | sed -nE 's#^((apps|contracts|packages|vendor)/[^/]+)/.*#\1#p' | sort -u); do
	case "$workspace" in apps/openlayer-e2e | apps/openlayer-tui) continue ;; esac
	if ! grep -q '"test":' "$workspace/package.json"; then
		echo "check-repo: $workspace has test files but no test script, so no command runs them" >&2
		exit 1
	fi
done

bun run --cwd apps/openlayer-claude-code-plugin build --check
bun scripts/check-orphans.ts
bash scripts/check-migrations.sh
