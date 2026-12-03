#!/usr/bin/env bash
# A stable identity keeps the designated requirement stable across builds. It has no Team ID, so
# macOS still asks once per Keychain item after each update. CODESIGN_IDENTITY=- signs ad hoc.
set -euo pipefail

identity="${CODESIGN_IDENTITY:-openlayer Local Signing}"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
native_dir="$repo_root/apps/openlayer-native"

app_name="Openlayer"
app_identifier="com.thisisnotcamilo.openlayer"

if [[ "$identity" == "-" ]]; then
  echo "warning: CODESIGN_IDENTITY=- signs ad hoc, for local verification only; the Keychain prompts again after each rebuild, so do not distribute this build" >&2
  signing_key="-"
else
  # codesign --sign matches names by substring, so sign with the SHA-1 of the one exact match.
  if ! identities="$(security find-identity -v -p codesigning)"; then
    echo "error: security find-identity failed; fix: run security find-identity -v -p codesigning, unlock the login keychain if it asks, and rerun" >&2
    exit 1
  fi
  hashes="$(printf '%s\n' "$identities" |
    awk -v name="\"$identity\"" '$1 ~ /\)$/ { hash = $2; $1 = $2 = ""; sub(/^ +/, ""); if ($0 == name) print hash }')"
  if [[ -z "$hashes" ]]; then
    echo "error: no valid code signing identity \"$identity\"; fix: run scripts/create-macos-signing-identity.sh <dir> and the commands it prints" >&2
    exit 1
  fi
  if [[ "$hashes" == *$'\n'* ]]; then
    echo "error: several valid identities named \"$identity\" (${hashes//$'\n'/ }); fix: keep one and remove the rest with security delete-identity -Z <sha1>" >&2
    exit 1
  fi
  signing_key="$hashes"
fi

target_dir="$(cargo metadata --format-version 1 --no-deps --manifest-path "$native_dir/Cargo.toml" |
  bun -e 'console.log(JSON.parse(await Bun.stdin.text()).target_directory)')"
app="$target_dir/aarch64-apple-darwin/release/bundle/macos/$app_name.app"

cd "$repo_root"
bun install --frozen-lockfile
# The bundler replaces the previous app only once compilation succeeded, so a failed build keeps it.
(cd "$native_dir" && bun run tauri build --bundles app --target aarch64-apple-darwin)

codesign --force --timestamp=none --options runtime \
  --identifier "$app_identifier.openlayerd" \
  --entitlements "$repo_root/scripts/bun-binary-entitlements.plist" \
  --sign "$signing_key" "$app/Contents/Resources/bin/openlayerd"
codesign --force --timestamp=none --options runtime \
  --entitlements "$native_dir/entitlements.plist" \
  --sign "$signing_key" "$app"

codesign --verify --deep --strict --verbose=4 "$app"
codesign -d -r- "$app"
echo "$app"
