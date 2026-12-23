#!/usr/bin/env bash
# Every TypeScript test that needs no container. test-services.sh runs the packages filtered out here.
set -euo pipefail
cd "$(dirname "$0")/.."
bun vitest run
bun test ./deploy
VITEST_MAX_WORKERS="${VITEST_MAX_WORKERS:-2}" bun --env-file=.env turbo run test \
	--concurrency="${OPENLAYER_CHECK_CONCURRENCY:-4}" \
	--filter='!@openlayer/openlayer-api' \
	--filter='!@openlayer/identity' \
	--filter='!@openlayer/test-fixtures' \
	--filter='!@openlayer/openlayer-electric-proxy' "$@"
