# Install the Linux app

Use this guide to install the openlayer desktop app on Linux, sign in to your server, upgrade, and uninstall. Each release has a `.deb`, an `.rpm`, and an AppImage. The packages are not signed.

## Before you start

- An x86_64 computer with glibc 2.35 or later and WebKitGTK 4.1. Releases are tested on Ubuntu 22.04, Ubuntu 24.04, Debian 12, and Fedora 43.
- A Secret Service, such as GNOME Keyring or KWallet. The app keeps your sign-in there.
- A default web browser for `https` links. Sign-in opens it.
- A GitHub account with access to the repository. The releases page is not public.
- The base URL of your openlayer server, such as `https://openlayer.example.com`.

## 1. Choose the release for your server

The app connects only to a server with the same API contract. Read your server's contract hash:

```sh
curl -s https://openlayer.example.com/.well-known/openlayer
```

Download the release whose notes give the same contract hash as `contractHash` in the response. With any other release, the app shows "<name> runs a different openlayer version" and refuses the server.

## 2. Download and check the package

1. From that release, download the package for your distribution:

	| Distribution | File |
	|---|---|
	| Ubuntu, Debian | `Openlayer_<version>_amd64.deb` |
	| Fedora | `Openlayer-<version>-1.x86_64.rpm` |
	| Any other | `Openlayer_<version>_amd64.AppImage` |

2. Compare its SHA-256 with the one in the release notes. The two must be equal.

	```sh
	sha256sum ~/Downloads/Openlayer_<version>_amd64.deb
	```

## 3. Install the package

On Ubuntu or Debian:

```sh
sudo apt install ~/Downloads/Openlayer_<version>_amd64.deb
```

On Fedora:

```sh
sudo dnf install ~/Downloads/Openlayer-<version>-1.x86_64.rpm
```

`apt` and `dnf` also install WebKitGTK and the other libraries the app needs. The package adds openlayer to the app grid and registers it for `openlayer://` links.

To use the AppImage instead, make it executable and run it. It does not register `openlayer://` links.

```sh
chmod +x ~/Downloads/Openlayer_<version>_amd64.AppImage
~/Downloads/Openlayer_<version>_amd64.AppImage
```

## 4. Add your server and sign in

1. Open openlayer. With no server yet, it shows **Connect to an openlayer server**.
2. In **Server address**, type your server's base URL, and click **Add server**.
3. Finish signing in in the browser, then return to the app.

If your desktop has no login keyring, the app creates one named "Login", and GNOME asks you to set its password.

## Check that it works

The app starts its own daemon for the server. Open **Settings**, then **Hosts**: this computer shows **Online**.

## Upgrade to a later release

1. Choose, download, and check the new release as in steps 1 and 2.
2. Quit openlayer.
3. Install the new package with the same `apt install` or `dnf install` command. It replaces the old version.

The app keeps your servers, sessions, and daemon state, because every release has the same app identifier, `com.thisisnotcamilo.openlayer`.

## Uninstall

```sh
sudo apt remove openlayer    # Ubuntu or Debian
sudo dnf remove openlayer    # Fedora
```

Your servers, logs, and daemon state stay in `~/.local/share/com.thisisnotcamilo.openlayer` and `~/.openlayer`. Delete both to remove everything.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "<name> runs a different openlayer version", with the server's hash and the app's | The server was deployed with a new API contract, or you installed the wrong release | Install the release whose contract hash matches the server, as in step 1 |
| The app waits at startup until you enter a password | Your desktop logs you in automatically, so the login keyring stays locked | Enter your login password in the keyring prompt |
| Sign-in says "This device has no keyring service" | No Secret Service is running | Install GNOME Keyring or KWallet, then try again |
