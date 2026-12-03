# Use remote hosts only

Use this guide to stop the desktop app's own daemon, so your sessions run only on remote hosts. You can still create tasks, review the agent's work, and send messages from the desktop app.

## Before you start

- A remote host that shows **Online** in **Settings**, then **Hosts**. To connect one, see [Run a remote daemon](remote-daemons.md).
- No session you need running on this device. Turning off the local daemon interrupts its sessions. It does not move them to a remote host.

## 1. Turn off the local daemon

1. In the desktop app, open **Settings**, then **Hosts**.
2. Under **Advanced**, turn off **Local daemon**.
3. In **Stop the local daemon?**, select **Stop daemon**.

openlayer stops the daemons that this desktop app started, and does not start them again while the setting is off. Your tasks and session history stay saved. Remote daemons and their sessions keep running.

The setting belongs to this desktop app, not to your account, and stays off after a restart. The browser does not show it.

## 2. Choose a remote host for new tasks

When you create a task, select a remote host in **Host**. The setting does not change the host of an existing draft or session.

## Check that it works

In **Settings**, then **Hosts**, this device shows **Offline** within a few minutes. It stays in the list with its history.

## Run sessions on this device again

Under **Advanced**, turn on **Local daemon**. openlayer starts a daemon for your signed-in account. When this device shows **Online**, select it in **Host**.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| This device stays **Online** | A daemon you launched from the CLI or another copy of openlayer is still running. The setting stops only the daemons this desktop app started | Stop that daemon where you started it. For a systemd service, stop or disable it, as in [Keep the daemon running with systemd](remote-daemons.md#4-keep-the-daemon-running-with-systemd) |
| **Could not stop the local daemon** | The stop request failed. Automatic startup stays off, but a daemon may still run | Select **Retry**, then check that the host shows **Offline** |
