#!/usr/bin/env bash
# Writes CHANGES.md: the upstream files this fork modified or renamed, which Apache-2.0 section 4(b)
# asks a redistributor to state. Rerun after changing upstream files.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
upstream_repository=https://github.com/humanlayer/humanlayer.git
upstream_commit=f9bd73534a9fb7099a274f951b698b1297122fd9

if ! git cat-file -e "$upstream_commit^{commit}" 2>/dev/null; then
	git fetch --quiet --no-tags "$upstream_repository" "$upstream_commit"
fi

changes=$(git -c diff.renameLimit=10000 diff --name-status -M "$upstream_commit" HEAD)
modified=$(awk -F'\t' '$1 == "M" { print "- `" $2 "`" }' <<<"$changes")
renamed=$(awk -F'\t' '$1 ~ /^R/ { print "- `" $2 "` is now `" $3 "`" (($1 == "R100") ? "" : ", modified") }' <<<"$changes")

{
	echo "# Changes from upstream"
	echo
	echo "openlayer is a modified fork of [humanlayer/humanlayer](https://github.com/humanlayer/humanlayer) at commit \`${upstream_commit:0:12}\`. This file lists the upstream files that openlayer changed, as Apache License 2.0 section 4(b) asks. Files not listed here are either unchanged from upstream or new in openlayer. \`scripts/generate-upstream-changes.sh\` generates it."
	echo
	echo "## Modified in place ($(grep -c . <<<"$modified"))"
	echo
	echo "$modified"
	echo
	echo "## Renamed ($(grep -c . <<<"$renamed"))"
	echo
	echo "$renamed"
} >CHANGES.md
echo "CHANGES.md: $(grep -c . <<<"$modified") modified, $(grep -c . <<<"$renamed") renamed"
