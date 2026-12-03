# openlayer-native

The desktop app for macOS and Linux. It wraps `openlayer-ui` in Tauri and runs an `openlayerd` daemon for each server you sign in to. No server address is compiled in; users add servers at runtime, as [Install the macOS app](../../docs/guide/macos-app.md) and [Install the Linux app](../../docs/guide/linux-app.md) describe.

| Build | Started by | Identifier | Loads `openlayer-ui` from |
| --- | --- | --- | --- |
| Release | `scripts/build-macos-native.sh`, `scripts/release-linux-native.sh` | `com.thisisnotcamilo.openlayer` | The bundled build |
| Dev | `bun run dev` here, without a devstack | `com.thisisnotcamilo.openlayer.dev` | `http://localhost:3000` |
| Devstack | `bun run dev` here, with a devstack | `com.thisisnotcamilo.openlayer.local.<stack>` | `https://app.<stack>.localhost` |

The identifier names the Keychain service and the app data directory, so the builds run side by side. Daemon state lives in `~/.openlayer/openlayer/servers/<server id>/`, or `servers-dev/` for the non-release builds.

## Run the dev build

| Command | Does |
| --- | --- |
| `bun --bun run openlayer:native` (repo root) | Runs the whole local stack and the app. Sync a devstack first: `bun --bun run devstack help` |
| `bun run dev` (this directory) | Builds the daemon into `bin/openlayerd` and runs `tauri dev`. Start the UI dev server first; this command does not |

With a devstack (`.devstack.json` at the repo root), `bun run dev` uses the `tauri.stack.json` that devstack generates.

## Build a signed app

The macOS release build is signed with a self-signed certificate named `openlayer Local Signing`. It keeps the code signature stable across builds. It is not an Apple Developer ID, so the app is not notarized.

You need an arm64 Mac with the Xcode command line tools, Rust from [rustup](https://rustup.rs), Bun with `bun install` run at the repo root, and OpenSSL 3 for the certificate script.

1. Create the certificate once, then run the three `security` commands the script prints, in order.

	```sh
	scripts/create-macos-signing-identity.sh ~/openlayer-signing
	```

2. Store `identity.p12` and its password in a password manager, then delete the directory. Every release is signed with this key; losing it changes the app's identity for every installed copy.
3. From the repo root, build the app. The script builds the daemon, `openlayer-ui`, and the app, signs and verifies them, and prints the app's path on its last line. `CODESIGN_IDENTITY=-` signs ad hoc, for local checks only.

	```sh
	scripts/build-macos-native.sh
	```

4. Quit openlayer, then replace the installed app.

	```sh
	rm -rf /Applications/Openlayer.app
	ditto "<path the script printed>" /Applications/Openlayer.app
	```

To redirect sign-in through `openlayer://oauth/callback` instead of a loopback listener on `127.0.0.1`, build with `VITE_PUBLIC_DESKTOP_SIGN_IN_REDIRECT=custom-scheme`.

## Release the macOS app

A release is one annotated `native-vX.Y.Z` tag and a GitHub release with the zipped app. Installed apps refuse a server with another contract hash, so cut a release whenever a deploy changes it.

1. Bump openlayer-native and tag it with the bump-version skill (`.claude/skills/bump-version/SKILL.md`).
2. Build the release from the tag, for the server it targets:

	```sh
	scripts/release-macos-native.sh native-v0.303.0 https://openlayer.example.com
	```

	The script builds from a clean clone of the tag. It stops when the version files differ from the tag, the server serves another contract hash, or the build changes a tracked file. It writes release notes with the commit, the zip's SHA-256, and the contract hash.

3. Push the bump commit to `main`, then the tag.
4. Run the `gh release create --verify-tag` command the script printed last.

## Release the Linux app

The Linux release adds a `.deb`, an `.rpm`, and an AppImage for x86_64 to the same tag's GitHub release. Run it on an x86_64 Linux host with Docker, git, curl, and python3, from a checkout that has the tag:

```sh
scripts/release-linux-native.sh native-v0.303.0 https://openlayer.example.com
```

It runs the macOS script's checks and builds in `linux/build.Dockerfile`, an Ubuntu 22.04 image, so the packages need glibc 2.35 at most. It installs the packages on Ubuntu 22.04 and 24.04, Debian 12, and Fedora 43 in clean containers. Then it prints `gh release upload`, or `gh release create` when the macOS assets are not published yet.

## Run the Linux e2e suite

The image's `e2e` stage runs the specs under Xvfb and headless Weston, against an `OPENLAYER_E2E_SERVER` whose contract hash matches the commit. From this directory:

```sh
docker build --target e2e -t openlayer-native-linux-e2e -f linux/build.Dockerfile linux
docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp/home \
  -v /etc/passwd:/etc/passwd:ro -v /etc/group:/etc/group:ro \
  -v "$PWD/../..:/src" -w /src/apps/openlayer-native openlayer-native-linux-e2e \
  bash -c 'bun install --frozen-lockfile && bun run build:e2e:linux'
for display in x11 wayland; do
  docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp/home \
    -e OPENLAYER_E2E_SERVER=https://openlayer.example.com \
    -v /etc/passwd:/etc/passwd:ro -v /etc/group:/etc/group:ro \
    -v "$PWD/../..:/src" -w /src/apps/openlayer-native openlayer-native-linux-e2e \
    linux/run-e2e.sh "$display"
done
```

## Versioning

`tauri.conf.json`, `package.json`, and `Cargo.toml` hold the same version. The bump-version skill raises all three for each release.
