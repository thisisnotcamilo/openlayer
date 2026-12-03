#!/usr/bin/env bash
# Fails when anything git would publish contains a string that must stay private: a tracked or untracked,
# not ignored file, or any patch, message or author identity in the history of HEAD: the generic patterns below, plus the operator's own in deploy/instances/denylist
# (gitignored, one Perl regex per line, # for comments), which this repository cannot list itself.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
patterns=$(mktemp)
trap 'rm -f "$patterns"' EXIT
printf '%s\n' 'tail[0-9a-f]{6}\.ts\.net' '@(?:gmail|hotmail|outlook|yahoo)\.com' >"$patterns"
if [ -f deploy/instances/denylist ]; then
	grep -vE '^[[:space:]]*(#|$)' deploy/instances/denylist >>"$patterns" || true
fi
status=0
if git grep --untracked -nIP -f "$patterns" -- ':!bun.lock' ':!Cargo.lock'; then
	status=1
fi
# A string deleted from the tree stays readable in history once pushed, so history is checked too.
if git log -p --format='commit %H%nauthor %an <%ae>%ncommitter %cn <%ce>%n%n%B' HEAD -- . ':!bun.lock' ':!Cargo.lock' |
	awk '/^commit [0-9a-f]{40}$/ { commit = substr($2, 1, 12) } { print commit ": " $0 }' |
	perl -ne 'BEGIN { open my $f, "<", shift or die; chomp(@p = <$f>); $re = join "|", map "(?:$_)", @p } if (/$re/) { print; $hit = 1 } END { exit($hit ? 1 : 0) }' "$patterns"; then
	:
else
	status=1
fi
if [ "$status" -ne 0 ]; then
	echo "check-denylist: remove the strings above before publishing" >&2
	exit 1
fi
echo "check-denylist: clean"
