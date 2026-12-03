# Run the daemon as a systemd user service

Use this on a Linux host with a user systemd. The service restarts after a failure and stops the daemon cleanly. systemd loads the daemon credential from a file with `LoadCredential=`, which keeps it out of the daemon's environment. Never pass it with `Environment=`. The CLI has no option that takes it on the command line, which every local user can read.

## 1. Save the daemon credential

Run as the user that runs the service, after `openlayer login`.

```bash
mkdir -p ~/.openlayer/openlayer && chmod 700 ~/.openlayer/openlayer
(umask 077 && openlayer daemon credential > ~/.openlayer/openlayer/daemon-credential)
```

With a launch token instead of a saved login, pipe it in: `printf '%s\n' <TOKEN> | OPENLAYER_LAUNCH_TOKEN_STDIN=1 openlayer daemon credential`. The CLI takes no token as an argument. Never print the file or copy it into the conversation.

## 2. Find the paths

```bash
command -v openlayer
command -v claude codex node bun 2>/dev/null
```

## 3. Write the service file

Create `~/.config/systemd/user/openlayer-daemon.service`. Use the full `openlayer` path from step 2.

The daemon and the agents inherit the service's `PATH`. Build it from the directories found in step 2, so `claude`, `codex`, `node`, and `bun` resolve.

```ini
[Unit]
Description=openlayer daemon
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
ExecStart=/absolute/path/to/openlayer daemon launch
LoadCredential=daemon-credential:/home/<user>/.openlayer/openlayer/daemon-credential
Environment="PATH=/home/<user>/.local/bin:/home/<user>/.bun/bin:/usr/local/bin:/usr/bin:/bin"
Restart=on-failure
RestartSec=5
RestartPreventExitStatus=77
TimeoutStopSec=60

[Install]
WantedBy=default.target
```

## 4. Start it

```bash
systemctl --user daemon-reload
systemctl --user enable --now openlayer-daemon.service
```

User services normally start only when the user logs in. To start the daemon at boot and keep it running after logout, enable lingering (needs sudo):

```bash
sudo loginctl enable-linger "$USER"
```

## 5. Check it

```bash
systemctl --user status openlayer-daemon.service --no-pager
journalctl --user -u openlayer-daemon.service -n 100 --no-pager
```

Do not use `journalctl -f` from the skill; it never exits.

## Stop it

```bash
systemctl --user disable --now openlayer-daemon.service
```
