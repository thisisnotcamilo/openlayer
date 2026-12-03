# Install the macOS app

Use this guide to install the openlayer desktop app on a Mac, sign in to your server, and upgrade the app. The app is signed with a self-signed certificate and is not notarized, so macOS blocks it until you allow it.

## Before you start

- A Mac with Apple silicon, on macOS 11 or later.
- A GitHub account with access to the repository. The releases page is not public.
- The base URL of your openlayer server, such as `https://openlayer.example.com`.

## 1. Choose the release for your server

The app connects only to a server with the same API contract. Read your server's contract hash:

```sh
curl -s https://openlayer.example.com/.well-known/openlayer
```

Download the release whose notes give the same contract hash as `contractHash` in the response. With any other release, the app shows "<name> runs a different openlayer version" and refuses the server.

## 2. Download and check the app

1. From that release, download `Openlayer-<version>-arm64.zip`.
2. Compare its SHA-256 with the one in the release notes. The two must be equal.

	```sh
	shasum -a 256 ~/Downloads/Openlayer-<version>-arm64.zip
	```

3. Unzip it into `/Applications`, and remove the quarantine mark so macOS lets it open:

	```sh
	ditto -x -k ~/Downloads/Openlayer-<version>-arm64.zip /Applications
	xattr -dr com.apple.quarantine /Applications/Openlayer.app
	```

## 3. Add your server and sign in

1. Open `/Applications/Openlayer.app`. With no server yet, it shows **Connect to an openlayer server**.
2. In **Server address**, type your server's base URL, and click **Add server**.
3. Finish signing in in the browser window that opens.
4. When macOS asks whether openlayer may use its Keychain item, enter your login password and click **Always Allow**.

## Check that it works

The app starts its own daemon for the server. Open **Settings**, then **Hosts**: this Mac shows **Online**.

## Upgrade to a later release

1. Choose, download, and check the new release as in steps 1 and 2.
2. Quit openlayer.
3. Replace the app:

	```sh
	rm -rf /Applications/Openlayer.app
	ditto -x -k ~/Downloads/Openlayer-<new version>-arm64.zip /Applications
	xattr -dr com.apple.quarantine /Applications/Openlayer.app
	```

4. Open the app. For each server, macOS asks once whether openlayer may use its Keychain item. Enter your login password and click **Always Allow**.

The app keeps your servers, sessions, and daemon state, because every release has the same app identifier, `com.thisisnotcamilo.openlayer`. The app's daemon updates with the app.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "<name> runs a different openlayer version", with the server's hash and the app's | The server was deployed with a new API contract, or you installed the wrong release | Install the release whose contract hash matches the server, as in step 1 |
| macOS says it cannot verify the app | The quarantine mark is still on the app | Run the `xattr` command in step 2 |
| macOS asks for Keychain access after every upgrade | The self-signed certificate has no Apple Team ID, so macOS treats each release as a new app | Click **Always Allow** once per server |
