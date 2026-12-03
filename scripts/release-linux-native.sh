#!/usr/bin/env bash
# Builds the Linux x86_64 release from a clean clone of the tag, inside the pinned Ubuntu 22.04
# image, so nothing in the working tree or on the host toolchain can reach the packages.
set -euo pipefail

usage="usage: scripts/release-linux-native.sh <native-vX.Y.Z> <server base URL>"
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

docker_arch="$(docker info --format '{{.Architecture}}')"
if [[ "$docker_arch" != "x86_64" ]]; then
  echo "error: Docker runs on $docker_arch; the Linux release is x86_64 only, and building under emulation is not supported. fix: run this script on an x86_64 Linux host" >&2
  exit 1
fi

if [[ "$(git -C "$repo_root" cat-file -t "$tag" 2>/dev/null)" != "tag" ]]; then
  echo "error: $tag is not an annotated tag; fix: git tag -a $tag -m \"openlayer-native $version\" <commit>" >&2
  exit 1
fi
commit="$(git -C "$repo_root" rev-parse "$tag^{commit}")"

work="$(mktemp -d "${TMPDIR:-/tmp}/openlayer-linux-release-$version.XXXXXX")"
clone="$work/openlayer"
git clone --quiet --depth 1 --branch "$tag" "file://$repo_root" "$clone"
native="$clone/apps/openlayer-native"

json_version() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$1"; }
for file in apps/openlayer-native/tauri.conf.json apps/openlayer-native/package.json; do
  found="$(json_version "$clone/$file")"
  [[ "$found" == "$version" ]] || { echo "error: $file has version $found, the tag says $version; fix: bump with the bump-version skill and retag" >&2; exit 1; }
done
cargo_version="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$native/Cargo.toml" | head -1)"
[[ "$cargo_version" == "$version" ]] || { echo "error: Cargo.toml has version $cargo_version, the tag says $version" >&2; exit 1; }

contract_hash="$(sed -n "s/.*CONTRACT_HASH = '\([0-9a-f]\{64\}\)'.*/\1/p" "$clone/contracts/openlayer-api-contract/src/contract-hash.generated.ts")"
server_hash="$(curl -fsS --max-time 20 "$server/.well-known/openlayer" | python3 -c 'import json, sys; print(json.load(sys.stdin)["contractHash"])')"
if [[ "$server_hash" != "$contract_hash" ]]; then
  echo "error: $server serves contract $server_hash, $tag builds $contract_hash; fix: deploy $tag to the server first, or release from the commit it runs" >&2
  exit 1
fi

image="openlayer-native-linux-build:$version"
docker build --quiet --target build -t "$image" -f "$native/linux/build.Dockerfile" "$native/linux" >/dev/null
in_build_image() {
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp/home -e CI=true \
    -v "$clone:/src" -v openlayer-native-cargo:/opt/cargo/registry -w /src "$image" bash -c "$1"
}

# The bundled daemon reports this version in its heartbeat instead of "dev".
in_build_image "bun install --frozen-lockfile && cd apps/openlayer-native && BUILD_VERSION=$version bun run tauri build"

if [[ -n "$(git -C "$clone" status --porcelain)" ]]; then
  git -C "$clone" status --short >&2
  echo "error: the build changed tracked files, so the artifact differs from $tag; fix: commit the change (often Cargo.lock or bun.lock) and retag" >&2
  exit 1
fi

bundle="$native/target/release/bundle"
deb="Openlayer_${version}_amd64.deb"
rpm="Openlayer-${version}-1.x86_64.rpm"
appimage="Openlayer_${version}_amd64.AppImage"
for asset in "deb/$deb" "rpm/$rpm" "appimage/$appimage"; do
  [[ -s "$bundle/$asset" ]] || { echo "error: the build did not produce $asset" >&2; exit 1; }
  cp "$bundle/$asset" "$work/"
done

# Ubuntu 22.04's glibc is the support floor the release notes promise, so a newer symbol fails here.
glibc_floor="2.35"
highest_glibc="$(in_build_image "objdump -T apps/openlayer-native/target/release/openlayer apps/openlayer-native/bin/openlayerd | grep -o 'GLIBC_[0-9.]*' | sort -uV | tail -1")"
if [[ "$(printf '%s\n%s\n' "GLIBC_$glibc_floor" "$highest_glibc" | sort -V | tail -1)" != "GLIBC_$glibc_floor" ]]; then
  echo "error: the binaries need $highest_glibc, above the GLIBC_$glibc_floor floor; fix: find the symbol with objdump -T and drop or gate the dependency that pulled it in" >&2
  exit 1
fi

verifier="$native/linux/verify-package.sh"
for target in ubuntu:22.04:"$deb" ubuntu:24.04:"$deb" debian:12:"$deb" fedora:43:"$rpm"; do
  docker run --rm -v "$work:/release:ro" -v "$verifier:/verify-package.sh:ro" "${target%:*}" bash /verify-package.sh "/release/${target##*:}"
done

deb_version="$(dpkg-deb -f "$work/$deb" Version 2>/dev/null || docker run --rm -v "$work:/release:ro" ubuntu:22.04 dpkg-deb -f "/release/$deb" Version)"
[[ "$deb_version" == "$version" ]] || { echo "error: $deb has Version $deb_version, expected $version" >&2; exit 1; }

sha256() { (cd "$work" && sha256sum "$1" | cut -d' ' -f1); }

cat >"$work/notes.md" <<EOF
openlayer for Linux $version, for x86_64 machines with glibc $glibc_floor or later and WebKitGTK 4.1. Checked by installing on Ubuntu 22.04, Ubuntu 24.04, Debian 12 (deb) and Fedora 43 (rpm).

- Commit: \`$commit\`
- SHA-256 of \`$deb\`: \`$(sha256 "$deb")\`
- SHA-256 of \`$rpm\`: \`$(sha256 "$rpm")\`
- SHA-256 of \`$appimage\`: \`$(sha256 "$appimage")\`
- Highest glibc symbol: \`$highest_glibc\`
- Contract hash: \`$contract_hash\`. The app connects only to a server that serves this hash at \`/.well-known/openlayer\`.

The packages are not signed. Follow [Install the Linux app](https://github.com/thisisnotcamilo/openlayer/blob/$tag/docs/guide/linux-app.md) to install and verify them.
EOF

echo "assets: $work/$deb $work/$rpm $work/$appimage"
echo "notes: $work/notes.md"
cat "$work/notes.md"
# Publishing is a separate command, so the assets users download are the ones checked above, not a rebuild.
echo "To publish, push the commit and $tag, then run:"
printf 'gh release upload %q %q %q %q --repo %q\n' "$tag" "$work/$deb" "$work/$rpm" "$work/$appimage" "$github_repo"
echo "or, when the macOS assets are not published yet:"
printf 'gh release create %q %q %q %q --repo %q --verify-tag --title %q --notes-file %q\n' \
  "$tag" "$work/$deb" "$work/$rpm" "$work/$appimage" "$github_repo" "openlayer for Linux $version" "$work/notes.md"
