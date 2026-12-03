#!/usr/bin/env bash
# Builds a release from a clean clone of the tag, so nothing in the working tree can reach the artifact.
set -euo pipefail

usage="usage: scripts/release-macos-native.sh <native-vX.Y.Z> <server base URL>"
tag="${1:?$usage}"
server="${2:?$usage}"

if [[ ! "$tag" =~ ^native-v([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
  echo "error: $tag is not a native-vX.Y.Z tag; $usage" >&2
  exit 1
fi
version="${BASH_REMATCH[1]}"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The printed gh command names the repository, so it works from any folder, such as the one with the assets.
github_repo="$(git -C "$repo_root" remote get-url origin | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')"
[[ "$github_repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] ||
  { echo "error: origin is not a GitHub repository ($github_repo); fix: git remote set-url origin git@github.com:<owner>/<repo>.git" >&2; exit 1; }

if [[ "$(git -C "$repo_root" cat-file -t "$tag" 2>/dev/null)" != "tag" ]]; then
  echo "error: $tag is not an annotated tag; fix: git tag -a $tag -m \"openlayer-native $version\" <commit>" >&2
  exit 1
fi
commit="$(git -C "$repo_root" rev-parse "$tag^{commit}")"

work="$(mktemp -d "${TMPDIR:-/tmp}/openlayer-release-$version.XXXXXX")"
clone="$work/openlayer"
git clone --quiet --depth 1 --branch "$tag" "file://$repo_root" "$clone"

for file in apps/openlayer-native/tauri.conf.json apps/openlayer-native/package.json; do
  found="$(bun -e "console.log(JSON.parse(await Bun.file('$clone/$file').text()).version)")"
  [[ "$found" == "$version" ]] || { echo "error: $file has version $found, the tag says $version; fix: bump with the bump-version skill and retag" >&2; exit 1; }
done
cargo_version="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$clone/apps/openlayer-native/Cargo.toml" | head -1)"
[[ "$cargo_version" == "$version" ]] || { echo "error: Cargo.toml has version $cargo_version, the tag says $version" >&2; exit 1; }

contract_hash="$(sed -n "s/.*CONTRACT_HASH = '\([0-9a-f]\{64\}\)'.*/\1/p" "$clone/contracts/openlayer-api-contract/src/contract-hash.generated.ts")"
server_hash="$(curl -fsS --max-time 20 "$server/.well-known/openlayer" | bun -e 'console.log(JSON.parse(await Bun.stdin.text()).contractHash)')"
if [[ "$server_hash" != "$contract_hash" ]]; then
  echo "error: $server serves contract $server_hash, $tag builds $contract_hash; fix: deploy $tag to the server first, or release from the commit it runs" >&2
  exit 1
fi

# The bundled daemon reports this version in its heartbeat instead of "dev".
app="$(BUILD_VERSION="$version" "$clone/scripts/build-macos-native.sh" | tail -1)"

if [[ -n "$(git -C "$clone" status --porcelain)" ]]; then
  git -C "$clone" status --short >&2
  echo "error: the build changed tracked files, so the artifact differs from $tag; fix: commit the change (often Cargo.lock or bun.lock) and retag" >&2
  exit 1
fi

plist_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")"
[[ "$plist_version" == "$version" ]] || { echo "error: Info.plist has CFBundleShortVersionString $plist_version, expected $version" >&2; exit 1; }

asset="Openlayer-$version-arm64.zip"
ditto -c -k --keepParent "$app" "$work/$asset"
mkdir "$work/unzipped"
ditto -x -k "$work/$asset" "$work/unzipped"
codesign --verify --deep --strict "$work/unzipped/Openlayer.app"
sha256="$(cd "$work" && shasum -a 256 "$asset" | cut -d' ' -f1)"

cat >"$work/notes.md" <<EOF
openlayer for macOS $version, for Apple silicon Macs on macOS 11 or later.

- Commit: \`$commit\`
- SHA-256 of \`$asset\`: \`$sha256\`
- Contract hash: \`$contract_hash\`. The app connects only to a server that serves this hash at \`/.well-known/openlayer\`.

The app is signed with a self-signed certificate and is not notarized. Follow [Install the macOS app](https://github.com/thisisnotcamilo/openlayer/blob/$tag/docs/guide/macos-app.md) to get past the first-launch block.
EOF

echo "asset: $work/$asset"
echo "notes: $work/notes.md"
cat "$work/notes.md"
# Publishing is a separate command, so the asset users download is the one checked above, not a rebuild.
echo "To publish, push the commit and $tag, then run:"
printf 'gh release create %q %q --repo %q --verify-tag --title %q --notes-file %q\n' \
  "$tag" "$work/$asset" "$github_repo" "openlayer for macOS $version" "$work/notes.md"
