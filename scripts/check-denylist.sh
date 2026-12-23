#!/usr/bin/env bash
# Fails when anything git would publish contains a string that must stay private: a tracked or untracked,
# not ignored file, or any patch, message or author identity in the history of HEAD: the generic patterns below, plus the operator's own in deploy/instances/denylist
# (gitignored, one Perl regex per line, # for comments), which this repository cannot list itself.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() {
	echo "check-denylist: $1" >&2
	exit 1
}

[ "$(git rev-parse --is-shallow-repository)" = false ] || fail "this clone is shallow, so its history cannot be checked"

patterns=$(mktemp)
history=$(mktemp)
trap 'rm -f "$patterns" "$history"' EXIT
printf '%s\n' 'tail[0-9a-f]{6}\.ts\.net' '@(?:gmail|hotmail|outlook|yahoo)\.com' >"$patterns"
if [ -f deploy/instances/denylist ]; then
	grep -vE '^[[:space:]]*(#|$)' deploy/instances/denylist >>"$patterns" || true
else
	echo "check-denylist: no deploy/instances/denylist, so only the generic patterns are checked" >&2
fi
perl -ne 'chomp; eval { qr/$_/ } or die "line $.\n"' "$patterns" 2>/dev/null ||
	fail "deploy/instances/denylist holds an invalid Perl regex"

status=0
# Runs a search whose exit status is 0 for a match, 1 for none, and anything else for a failure.
search() {
	local code=0
	"$@" || code=$?
	case "$code" in
		0) status=1 ;;
		1) ;;
		*) fail "a search failed with status $code" ;;
	esac
}

# A string deleted from the tree stays readable in history once pushed, so history is checked too. The
# metadata comes from its own log, because a path filter drops commits that change no other file. Both go
# to a file first, so a git that cannot read the history stops the check instead of looking like no match.
git log --format='commit %H%nauthor %an <%ae>%ncommitter %cn <%ce>%n%n%B' HEAD >"$history"
git log -p --format='commit %H' HEAD -- . ':!bun.lock' ':!Cargo.lock' >>"$history"
search_history() {
	awk '/^commit [0-9a-f]{40}$/ { commit = substr($2, 1, 12) } { print commit ": " $0 }' "$history" |
		perl -e '
			open my $file, "<", shift or exit 2;
			chomp(my @patterns = <$file>);
			my $any = join "|", map "(?:$_)", @patterns;
			my $hit = 0;
			while (<STDIN>) { if (/$any/) { print; $hit = 1 } }
			exit($hit ? 0 : 1);
		' "$patterns"
}

search git grep --untracked -nIP -f "$patterns" -- ':!bun.lock' ':!Cargo.lock'
search search_history
[ "$status" -eq 0 ] || fail "remove the strings above before publishing"
echo "check-denylist: clean"
