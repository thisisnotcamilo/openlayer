# Run a remote daemon

Use this guide to run sessions on a Linux or macOS host other than the one in front of you, and to keep its daemon running. For a first run with one launch token, follow the [remote daemon tutorial](../tutorials/remote-daemon.md) instead.

## Before you start

- An openlayer instance, and an account on it.
- A shell on the host, as the user the agents will run as. Agents can reach everything that user can: sudo, the `docker` group, Git credentials. Give it as little as the work needs.
- On the host: `git`, and the coding agent you will use, signed in. For Claude Code, `claude` on the `PATH`.

## 1. Install the CLI

The CLI and its daemon have your instance's origins built in, so only a build for your instance works. Build it on the instance host as [the CLI](../../deploy/README.md#the-cli) section of the self-hosting guide shows, copy the binary for the host's platform, and install it:

```sh
mkdir -p ~/.local/bin
install -m 0755 openlayer-linux-x64 ~/.local/bin/openlayer
openlayer --help
```

## 2. Sign the host in

Choose one way to sign in.

**With a terminal you can use interactively.** Run `openlayer login`, open the URL it prints in any browser, check that the page shows the same code, and select **Allow**. The CLI saves the login on the host.

```sh
openlayer login
openlayer daemon launch
```

**Without an interactive terminal**, for example from a provisioning script. In the web app, open **Settings**, then **Hosts**, and select **Generate launch token**. Copy the command it shows. It passes the token on standard input, so the token never appears in the process list:

```sh
printf '%s\n' <TOKEN> | OPENLAYER_LAUNCH_TOKEN_STDIN=1 openlayer daemon launch
```

A launch token works once and expires after 24 hours.

## 3. Check that it works

Open **Settings**, then **Hosts**. The host shows **Online**. In the composer, the host appears in the **Host** menu.

![The Hosts settings page with the host workstation online](../images/readme-hosts.png)

## 4. Keep the daemon running with systemd

`openlayer daemon launch` runs in the foreground. On a Linux host with systemd, run it as a user service instead. The repository ships the unit file `deploy/host/systemd/openlayer-daemon.service`. It reads the CLI from `~/.local/bin/openlayer` and its credential from a file that systemd hands over with `LoadCredential=`, so the credential is not in the daemon's environment.

Write the credential file. After `openlayer login`, run:

```sh
mkdir -p ~/.openlayer/openlayer && chmod 700 ~/.openlayer/openlayer
(umask 077 && openlayer daemon credential > ~/.openlayer/openlayer/daemon-credential)
```

To use a launch token instead, pipe it in: `printf '%s\n' <TOKEN> | OPENLAYER_LAUNCH_TOKEN_STDIN=1 openlayer daemon credential`.

Install and start the unit:

```sh
install -D -m 0644 deploy/host/systemd/openlayer-daemon.service ~/.config/systemd/user/openlayer-daemon.service
systemctl --user daemon-reload
systemctl --user enable --now openlayer-daemon.service
sudo loginctl enable-linger "$USER"
```

`enable-linger` starts the service at boot and keeps it running after you log out. If `claude` or `codex` is outside `~/.local/bin`, `/usr/local/bin`, `/usr/bin`, and `/bin`, edit the unit's `Environment="PATH=..."` line.

Read the logs with `journalctl --user -u openlayer-daemon.service -f`. On a host without systemd, run `openlayer daemon launch` inside `tmux` or another process supervisor.

## Run the daemon in a container

The login and the daemon credential live in `~/.openlayer/openlayer/`, so a recreated container loses them. Set `OPENLAYER_HOME` to a mounted directory, and run `openlayer login` and `openlayer daemon launch` with the same environment and volume:

```yaml
services:
  daemon:
    environment:
      OPENLAYER_HOME: /var/lib/openlayer
    volumes:
      - openlayer-auth:/var/lib/openlayer

volumes:
  openlayer-auth:
```

The files in that volume are credentials. To update the daemon, rebuild the image with the new CLI.

## Keep task files out of `.gitignore`

The daemon links each task's files into the repository at `.openlayer/tasks/`, and adds that path to `.gitignore` when Git does not already ignore it. To leave `.gitignore` unchanged, add `.openlayer/tasks/` to `.git/info/exclude` in the repository, or to a global ignore file such as `~/.config/git/ignore`, before the daemon starts.

## Update the daemon

**Settings**, **Hosts** marks a daemon **Outdated** when it is older than the app. Daemons do not update themselves. Build and install the CLI for the new release as in step 1, then restart the daemon:

```sh
systemctl --user restart openlayer-daemon.service
```

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The daemon exits with status 77 and systemd does not restart it | Its credential was rejected for 30 seconds: the host was revoked, the login that minted it signed out, it was unused for 14 days, or your membership ended. The daemon prints the reason | Run `openlayer login`, write the credential file again, and restart the service |
| Every daemon on the host stopped after `openlayer logout` | Signing out ends the login that the daemons run on | Run `openlayer login`, then launch them again |
| `openlayer daemon launch` fails after a restart that used a launch token | A launch token works once | Generate a new token, or use `openlayer login` |
| The CLI says you are signed out | The saved login ended or expired, and the CLI deleted it | Run `openlayer login` |
| A restored container or VM shows up as a new host | The host ID lives in `~/.openlayer/openlayer/`, which the restore did not keep | Keep that directory on a volume. See [how remote daemons work](../explanation/remote-daemons.md#containers) |

## Related pages

- [Use remote hosts only](local-daemon.md), to stop the desktop app's own daemon.
- [How remote daemons work](../explanation/remote-daemons.md), for the trust model and network access.
