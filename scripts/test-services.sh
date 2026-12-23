#!/usr/bin/env bash
# The tests that need Postgres, Electric, and durable streams, against containers this script owns.
set -euo pipefail
cd "$(dirname "$0")/.."
trap 'wait; bun scripts/test-services-down.ts' EXIT
bun scripts/test-services-up.ts
bun scripts/test-services-wait.ts
# Beside the suites below, because it mostly waits: each device login polls on a 5 s interval.
bun scripts/test-zitadel-contract.ts &
zitadel_pid=$!
# Above 3, Bun has segfaulted.
bun --env-file=.env turbo run test --concurrency=3 \
	--filter=@openlayer/openlayer-api \
	--filter=@openlayer/identity \
	--filter=@openlayer/test-fixtures \
	--filter=@openlayer/openlayer-electric-proxy
bun --env-file=.env vitest run --config apps/openlayer-daemon/vitest.config.ts --project database
wait "$zitadel_pid"
