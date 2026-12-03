# Run a task on a remote host

At the end of this tutorial, the agent has added one file to a Git repository on a remote Linux or macOS host. You start and watch it from the web app.

## Before you start

- An account on an openlayer instance, and the web app open in a browser.
- SSH access to the remote host, with Git and Claude Code installed there. Sign Claude Code in on that host: run `claude`, then `/login`.
- On the remote host, the openlayer CLI built for your instance, installed as `openlayer` on the `PATH`. Follow [install the CLI](../guide/remote-daemons.md#1-install-the-cli).
- A Git repository on the remote host with no changes you need to keep. The agent writes into it directly.

## 1. Generate a launch token

In the web app, select the gear icon at the bottom right of the window to open settings, then select **Hosts**. Select **Generate launch token**.

The page shows a launch command with the token filled in, and when the token expires. Hover over the command and select its copy button. A launch token registers one daemon and expires after 24 hours.

## 2. Start the daemon

Connect to the remote host with SSH and paste the command. It has this form:

```sh
printf '%s\n' <TOKEN> | OPENLAYER_LAUNCH_TOKEN_STDIN=1 openlayer daemon launch
```

The command passes the token on standard input, so the token never appears in the process list. The daemon runs in the foreground: keep the SSH session open.

In **Settings**, **Hosts**, the remote host shows **Online**.

![The Hosts settings page with one online host and a button to generate a launch token](../images/readme-hosts.png)

## 3. Create a task on the remote host

In the web app, select **Create task**. In the composer:

1. In **Host**, select the remote host.
2. Select **Working directory**, type the full path of the repository on the remote host, and select the **Use directory** item that appears.
3. In the prompt box, write: `Create a file named remote-test.md that contains one line: Remote daemon task complete. Do not change other files.`
4. In the **Workflow** menu, select **Freeform**.
5. In the worktree menu, select **No worktree**, so that the agent works in the repository itself.
6. Select the send button, or press Cmd+Enter (Ctrl+Enter on Linux).

The task page opens with one session. The agent runs on the remote host.

## 4. Check the result

Select the session row to watch the agent work. You can also open the task from another computer or a phone and send the agent messages from there.

When the session finishes, check the repository on the remote host:

```sh
git status --short
cat remote-test.md
```

`git status` lists `remote-test.md` and `.gitignore`, where the daemon adds `.openlayer/tasks/` for the task's documents. The file contains:

```text
Remote daemon task complete.
```

## Next steps

- [Run a remote daemon](../guide/remote-daemons.md), to keep the daemon running after you disconnect, with systemd, and to update it.
- [How remote daemons work](../explanation/remote-daemons.md), for the trust model and network access.
