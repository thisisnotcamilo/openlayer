#!/usr/bin/env bash
# Fails when a committed file generated from the web's code or the API contract is stale.
set -euo pipefail
cd "$(dirname "$0")/.."
bash apps/openlayer-tui/scripts/check-parity.sh
bash packages/openlayer-client-rs/codegen/generate-client.sh --check
bun apps/openlayer-tui/scripts/surface-inventory/inventory.ts | diff -u apps/openlayer-tui/docs/surface-inventory.md -
