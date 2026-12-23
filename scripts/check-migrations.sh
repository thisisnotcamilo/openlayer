#!/usr/bin/env bash
# Fails when packages/db/src/schema.ts has a change that no migration in packages/db/drizzle carries.
set -euo pipefail
cd "$(dirname "$0")/../packages/db"

# drizzle-kit resolves --out against its working directory, so the copy stays inside the package.
generated="$(mktemp -d ./.check-migrations.XXXXXX)"
trap 'rm -rf "$generated"' EXIT
cp -R drizzle/. "$generated"

# With no terminal, drizzle-kit fails instead of asking whether a column was renamed.
if ! log="$(bun --bun drizzle-kit generate --dialect postgresql --schema ./src/schema.ts --out "$generated" </dev/null 2>&1)"; then
	echo "$log" >&2
	exit 1
fi
if ! diff -r drizzle "$generated"; then
	echo "check-migrations: the schema changed without a migration; run bun run db:migrations:generate" >&2
	exit 1
fi
echo "check-migrations: every schema change has a migration"
