#!/usr/bin/env bash
# Regenerates codegen/openapi-3.0.json and src/api/generated.rs from the oRPC contract.
# --check: regenerate into a temp dir and fail on any difference from the committed files.
set -euo pipefail
crate="$(cd "$(dirname "$0")/.." && pwd)"
spec="$crate/codegen/openapi-3.0.json"
client="$crate/src/api/generated.rs"
out_spec="$spec"
out_client="$client"
if [[ "${1:-}" == "--check" ]]; then
	tmp="$(mktemp -d)"
	trap 'rm -rf "$tmp"' EXIT
	out_spec="$tmp/openapi-3.0.json"
	out_client="$tmp/generated.rs"
fi
bun "$crate/codegen/generate-openapi.ts" "$out_spec"
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" cargo run -q -p openlayer-client-codegen -- "$out_spec" >"$out_client.tmp"
rustfmt --edition 2024 "$out_client.tmp"
mv "$out_client.tmp" "$out_client"
if [[ "$out_spec" != "$spec" ]]; then
	stale=0
	diff -u "$spec" "$out_spec" || stale=1
	diff -u "$client" "$out_client" || stale=1
	if [[ "$stale" == 1 ]]; then
		echo "The Rust API client does not match the oRPC contract: run packages/openlayer-client-rs/codegen/generate-client.sh and commit the result." >&2
		exit 1
	fi
	echo "The Rust API client matches the oRPC contract."
fi
