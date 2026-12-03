# Run your first task

At the end of this tutorial, the agent has run one task on your computer and you have read what it wrote.

## Before you start

- The address of an openlayer instance, such as `https://openlayer.example.com`, and an account on it. An admin creates accounts as [first sign-in](../../deploy/README.md#first-sign-in) shows.
- A macOS or Linux computer with a terminal and Git.
- Claude Code installed and signed in, with `claude` on the `PATH`. To use Codex instead, follow the [Codex guide](../guide/codex.md) first.

> **On the local devstack.** The instance address is the `ui` route that `bun --bun run devstack status --json` prints, such as `https://app.main.localhost`. Sign in as the stack's test user, as `.claude/skills/test-it-locally/SKILL.md` describes.

## 1. Sign in to your instance

Open your instance's address in a browser and sign in.

You see the task list, with **Create task** at the top. Sign in here before you use the CLI, because the first sign-in accepts your invitation.

## 2. Install the CLI

The CLI and its daemon have your instance's origins built in, so only a build for your instance works. Build it as [the CLI](../../deploy/README.md#the-cli) section of the self-hosting guide shows, or ask your admin for the binary. Install the binary for your platform in a directory on your `PATH`, and check that it runs:

```sh
mkdir -p ~/.local/bin
install -m 0755 openlayer-<target> ~/.local/bin/openlayer
openlayer --help
```

You see the list of `openlayer` commands.

> **On the local devstack.** Use the CLI from source. In each shell that runs it, set the environment from "Local CLI testing" in `.claude/skills/test-it-locally/SKILL.md`. Then, from the repository root, write `bun --bun apps/cli/src/index.ts --local` wherever this page writes `openlayer`.

## 3. Connect this computer as a host

Sign the CLI in:

```sh
openlayer login
```

It prints a URL and a code:

```text
  Open this URL to sign in:

    https://openlayer.example.com:8443/ui/v2/login/device?user_code=BZDS-PDGB

  Check that the page shows the code BZDS-PDGB.

  Waiting for approval...
```

Open the URL in your browser. Check that the page shows the same code and select **Continue**. Pick your account if openlayer asks, then select **Allow** on "openlayer-cli would like to connect". The CLI prints `Login successful.`

Start the daemon in the same terminal:

```sh
openlayer daemon launch
```

It prints `Starting daemon...` and keeps running in the foreground. Leave this terminal open.

In the web app, select the gear icon at the bottom right of the window to open settings, then select **Hosts**. Your computer shows **Online** under its host name.

![The Hosts settings page with the host workstation online and a button to generate a launch token](../images/readme-hosts.png)

To get a host without the CLI on a Mac, install the [macOS app](../guide/macos-app.md) instead. Its daemon starts with the app.

## 4. Create a small Git repository

In a second terminal, create a repository with one script:

```sh
mkdir ~/greeter && cd ~/greeter
git init
printf '#!/bin/sh\necho "Hello, world"\n' > greet.sh
chmod +x greet.sh
git add greet.sh && git commit -m "Add greet.sh"
./greet.sh
```

The script prints `Hello, world`.

## 5. Create a task in the composer

In the web app, select **Create task**. The composer opens under the heading "What should we build today?".

1. Select the **Host** menu, the cloud icon, and check that your computer is selected. It is listed by its host name.
2. Select **Working directory**, type the full path of `~/greeter`, such as `/home/you/greeter`, and select the **Use directory** item that appears.
3. In the prompt box, write: `Make greet.sh take a name as its first argument and print Hello, <name>. Print Hello, world when no name is given.`
4. Choose a workflow in the **Workflow** menu. The composer remembers your last choice.
   - Select **RPI** to see the agent plan first. It writes research questions, research, and a design before it changes code.
   - Select **Freeform** to have the agent change the script at once. Then, in the worktree menu, select **No worktree**, so that the agent works in `~/greeter` itself.
5. Keep **Claude Code** and its default model and effort.
6. Select the send button, or press Cmd+Enter (Ctrl+Enter on Linux).

openlayer fills in the task title and slug above the prompt, then opens the task page.

![The composer with a prompt, set to Claude Code, the RPI workflow, and a selected directory](../images/readme-composer.png)

## 6. Watch the session

The task page opens. It lists one session with the status **running**. With **RPI**, its title starts with `research-questions`. The **Graph** tab on the right shows the workflow's phases.

![A task in the RPI workflow after its research and design sessions, with the phase graph beside it](../images/readme-rpi-task.png)

Select the session row. If a hotkeys guide opens the first time, press Esc. The session page shows the agent's messages and tool calls as they arrive. You can send it a message from the box at the bottom.

## 7. Read what the agent wrote

The daemon keeps the task's documents under `.openlayer/tasks/` in your repository, and adds that directory to `.gitignore`.

With **RPI**, the agent writes one Markdown document per phase. Open the **Artifacts** tab on the task page to read them. They are also in `.openlayer/tasks/<task-slug>/`: `task.md` holds your prompt, and numbered files such as `01-research-questions-greeter.md` hold each phase's document.

The task moves on from research to design on its own, then waits for you to review the design.

With **Freeform**, the agent changes `greet.sh`. When the session status shows **idle**, check its work in the second terminal:

```sh
git diff
./greet.sh Ada
```

The script prints `Hello, Ada`.

## Next steps

- [Run a workflow](../guide/skills-workflows.md), to take an RPI task through implementation.
- [Set up a workspace](../guide/workspaces.md), to give each task its own worktree.
- [Run a task on a remote host](remote-daemon.md).
