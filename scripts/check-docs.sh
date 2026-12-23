#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bun scripts/check-doc-links.ts
bun scripts/check-reference-coverage.ts
bun scripts/run-vale.ts --no-wrap README.md CONTRIBUTING.md docs/README.md docs/tutorials docs/guide \
	docs/explanation docs/reference apps/*/README.md packages/*/README.md patches/README.md
