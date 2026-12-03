# Claude Code plugin

This plugin mirrors the Claude Code sessions you start in a terminal to openlayer. They show in the web app beside your other sessions, and from there you can reply, stop a turn, answer permission prompts, and comment on task files.

## Before you start

- Claude Code 2.1.287 or later (`claude --version`).
- Node and git on your `PATH`.
- The address you open your openlayer web app at, such as `https://openlayer.example.com`.

## Install

```sh
claude plugin marketplace add thisisnotcamilo/openlayer
claude plugin install openlayer@openlayer
```

When you enable the plugin, Claude Code asks for your openlayer URL. To change it later, run `/plugin configure openlayer@openlayer` in Claude Code, or `claude plugin configure openlayer@openlayer` in a shell, then restart Claude Code.

The plugin reads your instance's other addresses from `<URL>/.well-known/openlayer` and keeps the last copy for starts without network. If it asks you to set `OPENLAYER_API_URL`, it could not read that document; its log says why.

## Sign in and mirror a session

1. In a git repository, run `claude`, then `/openlayer login`. Check that the browser page shows the same code, and approve it.
2. Send a prompt. The footer shows the task, and `/openlayer open-session` opens the session in the web app.

On a host without a browser, run `node <plugin directory>/dist/cli.js login` (also `status` and `logout`), or set `OPENLAYER_PAT`.

## What the plugin sends

- Prompts, replies, tool calls and their results, your `!` shell commands, compactions, token use, and the session status. Subagents show under their Agent call.
- The task diff: for a task the session made, the working tree against `HEAD` at the first prompt. `.env` files and `.openlayer/` stay out.
- The task files the agent writes in `.openlayer/tasks/<slug>`.

A session joins, in order: the target of `/openlayer attach`, the task in `OPENLAYER_TASK`, the task the worktree belongs to, or a new task titled with the first line of your prompt.

While you are signed in, your computer shows as a host in **Settings**, **Hosts**. The web app cannot start a session on it, and you set the model and effort in Claude Code. Sessions the openlayer daemon runs are already mirrored, so the plugin does nothing in them.

## Footer

| Text | Meaning |
|---|---|
| `/openlayer login` | Not signed in |
| `signing in…` | A login waits for approval in the browser |
| `ready` | Signed in; the next prompt links this session |
| `<task> ↑3 · plan.md` | Linked. 3 updates wait to send; `plan.md` synced last |
| `next prompt → <task>` | After `/openlayer attach` |
| `off` | Mirroring is off for this session |
| `disabled` | A daemon session, or `OPENLAYER_CLAUDE_DISABLE=1` |
| `⚠ <reason>` | Mirroring stopped, or the login needs renewing |

## Slash commands

| Command | Does |
|---|---|
| `/openlayer`, `/openlayer status` | Shows the channel, sign-in, task, session link, pending updates, and any problem |
| `/openlayer session` | Shows the session's link and copies it |
| `/openlayer open-session` | Opens the session in the browser |
| `/openlayer login [channel]` | Signs in |
| `/openlayer logout [channel]` | Signs out and stops mirroring |
| `/openlayer attach <task id or slug, or new>` | The next prompt joins that task as a new session. Kept across a restart |
| `/openlayer off`, `/openlayer on` | Stops or restarts mirroring this session. `on` also resends the task files and diff |

## Settings

The plugin reads these from the environment Claude Code starts in. Restart Claude Code after you change one.

| Variable | Effect |
|---|---|
| `OPENLAYER_CHANNEL` | `prod` (default) or `local`. `login` saves its channel too |
| `OPENLAYER_TASK` | The task new sessions join, or `new` |
| `OPENLAYER_PAT` | A personal access token, used instead of the saved login. Bash commands never see it |
| `OPENLAYER_CLAUDE_DISABLE=1` | Turns mirroring off; `status`, `login`, and `logout` still work |
| `OPENLAYER_CLAUDE_NO_BROWSER=1` | `login` and `open-session` print the link instead of opening a browser, and `session` copies nothing |
| `OPENLAYER_API_URL`, `OPENLAYER_SYNC_URL`, `OPENLAYER_APP_URL` | Override the addresses the discovery document gives |
| `OPENLAYER_HOME` | Where state lives (default `~/.openlayer/openlayer`). The log is `claude-code/logs/claude-code-openlayer.log` |

## Update or remove

```sh
claude plugin update openlayer@openlayer      # then restart Claude Code
claude plugin uninstall openlayer@openlayer
```
