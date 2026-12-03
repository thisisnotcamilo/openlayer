#!/bin/sh
# Runs a command under one machine-wide lock, so heavy checks from parallel worktrees queue instead of
# exhausting memory. Nested calls (test -> test:local:services) skip the lock instead of deadlocking.
set -eu
if [ -n "${OPENLAYER_HEAVY_LOCK_HELD:-}" ]; then exec "$@"; fi
lock="${TMPDIR:-/tmp}/openlayer-heavy.lock"
export OPENLAYER_HEAVY_LOCK_HELD=1
if command -v flock >/dev/null 2>&1; then exec flock "$lock" "$@"; fi
exec lockf -k "$lock" "$@"
