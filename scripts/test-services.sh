#!/usr/bin/env bash
# The tests that need Postgres, Electric, and durable streams, against containers this script owns.
set -euo pipefail
cd "$(dirname "$0")/.."
trap 'bun scripts/test-services-down.ts' EXIT
bun scripts/test-services-up.ts
bun scripts/test-services-wait.ts
# Above 3, Bun has segfaulted.
bun --env-file=.env turbo run test --concurrency=3 \
	--filter=@openlayer/openlayer-api \
	--filter=@openlayer/identity \
	--filter=@openlayer/test-fixtures \
	--filter=@openlayer/openlayer-electric-proxy
bun --env-file=.env vitest run --config apps/openlayer-daemon/vitest.config.ts --project database
