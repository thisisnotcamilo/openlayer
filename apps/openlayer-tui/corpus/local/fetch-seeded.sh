#!/usr/bin/env bash
# Exports seeded bench artifacts byte-exact from the local dev DB.
# Usage: fetch-seeded.sh [OUT_DIR] [ARTIFACT_ID...]
# Default: fetches the 1.86 MB "huge" seed, which is too large to commit,
# into ${OPENLAYER_TUI_CORPUS:-$HOME/.openlayer/tui-corpus}/seeded.
set -euo pipefail
repo_root="$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)/.."
out="${1:-${OPENLAYER_TUI_CORPUS:-$HOME/.openlayer/tui-corpus}/seeded}"
shift || true
ids=("${@:-01a25b9f-4fee-7199-887b-9413d38f06d9}")
mkdir -p "$out"
for id in "${ids[@]}"; do
	[[ "$id" =~ ^[0-9a-f-]{36}$ ]] || { echo "invalid artifact id: $id" >&2; exit 1; }
	# base64 keeps the bytes exact; psql output would add a trailing newline.
	b64="$(cd "$repo_root" && docker compose exec -T postgres psql -U postgres electric -Atc \
		"select encode(convert_to(content, 'UTF8'), 'base64') from artifacts where id = '$id'")"
	[[ -n "$b64" ]] || { echo "artifact $id not found in the dev DB" >&2; exit 1; }
	printf '%s' "$b64" | base64 -d > "$out/$id.md"
	echo "$out/$id.md ($(wc -c < "$out/$id.md") bytes)"
done
