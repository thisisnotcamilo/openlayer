---
name: bump-version
description: Bump the version of one or more packages (openlayer-native, cli, rpi-plugin, claude-code-plugin), update every synced file and lockfile, commit, and tag the release. Use when cutting a release or asked to bump versions.
user-invocable: true
---

Versions are set by hand in the files below. Bump only to cut a release or to mark a minor or major change, never in regular commits.

## 1. Bump the named packages

Default: minor plus 1, patch 0 (`0.134.x` to `0.135.0`). Major only if asked.

Set the identical version in every file listed.

| package | tag prefix | files |
|---|---|---|
| openlayer-native | `native-v` | `apps/openlayer-native/tauri.conf.json` `"version"` · `apps/openlayer-native/package.json` `"version"` · `apps/openlayer-native/Cargo.toml` `version =` |
| cli | `cli-v` | `apps/cli/package.json` `"version"` |
| rpi-plugin | `rpi-plugin-v` | `apps/openlayer-rpi-claude-plugin/.claude-plugin/plugin.json` `"version"` · `marketplace.json` (same dir) top-level `"version"` **and** `plugins[0].version` |
| claude-code-plugin | `claude-code-plugin-v` | `apps/openlayer-claude-code-plugin/package.json` `"version"` · `apps/openlayer-claude-code-plugin/src/server.ts` `serverInfo.version` |

## 2. Update the lockfiles

`bun.lock` records each workspace version, and `Cargo.lock` records the openlayer-native version. A stale lockfile fails `bun install --frozen-lockfile`, or makes the release build rewrite `Cargo.lock` and dirty the tree.

```sh
bun install
cargo metadata --format-version 1 --manifest-path apps/openlayer-native/Cargo.toml >/dev/null   # openlayer-native only
bun run --cwd apps/openlayer-claude-code-plugin build                                            # claude-code-plugin only
```

## 3. Check and commit

Every file listed for a package must hold the identical version: check each one in `git grep -n '<new version>'`. rpi-plugin's `marketplace.json` has two hits, claude-code-plugin also matches in its built `dist/`, and the lockfiles match too. Commit the version files and lockfiles together, with a message that names the new versions.

## 4. Tag

Create one annotated tag per bumped package on the bump commit, named with its prefix and version:

```sh
git tag -a native-v0.302.0 -m "openlayer-native 0.302.0"
```

Push the tag only after the bump commit is on `origin/main`, so the tag never points at a commit the remote lacks: `git push origin main && git push origin <tag>`. Ask the user before pushing.

For openlayer-native, the tag is the input of the release: run `scripts/release-macos-native.sh <tag> <server base URL>` and `scripts/release-linux-native.sh <tag> <server base URL>` as [Release the macOS app](../../../apps/openlayer-native/README.md#release-the-macos-app) and [Release the Linux app](../../../apps/openlayer-native/README.md#release-the-linux-app) describe.
