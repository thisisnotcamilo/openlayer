# openlayer docs

Pick a page by what you need to do. To install an instance, start with [Self-hosting openlayer](../deploy/README.md).

## Tutorials

Follow one from start to finish to see openlayer work.

- [Run your first task](tutorials/first-session.md): connect your computer as a host and run one task.
- [Run a task on a remote host](tutorials/remote-daemon.md): start a daemon on another host with a launch token and run one task there.

## How-to guides

Steps for one job, for readers who know the basics.

| Guide | Use it to |
|---|---|
| [Run a workflow](guide/skills-workflows.md) | Start a task in the composer and take it to a pull request |
| [Set up a workspace](guide/workspaces.md) | Give each task its own worktrees |
| [Run a remote daemon](guide/remote-daemons.md) | Keep a daemon running on another host, with systemd or in a container |
| [Use remote hosts only](guide/local-daemon.md) | Stop the desktop app's own daemon |
| [Install the macOS app](guide/macos-app.md) | Install, sign in, and upgrade on a Mac |
| [Install the Linux app](guide/linux-app.md) | Install, sign in, upgrade, and uninstall on Linux |
| [Set up Codex](guide/codex.md) | Run sessions with Codex |
| [Run Claude through Amazon Bedrock](guide/bedrock.md) | Send Claude Code sessions to Bedrock |
| [Route models through an LLM gateway](guide/llm-gateways.md) | Send model traffic through your own proxy |
| [Connect Linear and run ticket workflows](guide/linear-integration.md) | Create tasks from Linear issues |
| [Mirror your Claude Code sessions](../apps/openlayer-claude-code-plugin/README.md) | Show the sessions you start in a terminal in openlayer |

## Explanation

Background on why openlayer works the way it does.

- [How remote daemons work](explanation/remote-daemons.md): where sessions run, and the trust model.
- [How openlayer tasks keep related work together](explanation/tasks.md): tasks, sessions, and shared files.
- [How workflow phases fit together](explanation/workflow-phases.md): why a task moves through phases, and how much process to choose.
- [How workspace configuration works](explanation/workspace-model.md): shared and local config, and repositories that work together.

## Reference

Facts to look up.

- [Workspace config](reference/workspace-config.md): every field, default, and merge rule.
- [Skills and workflows](reference/skills-workflows.md): every skill, its inputs, and the documents it writes.
- [Subagent models and effort](reference/subagent-models.md): the model and effort of each subagent.
- [System prompt additions](reference/system-prompt-additions.md): the text openlayer adds to a session's system prompt.
- [Daemon](reference/daemon.md): files, credentials, exit statuses, and network access.
- [Environment variables](reference/environment-variables.md): provider and gateway variables, and where the apps read them.

## For contributors

- [Docs style guide](style-guide.md): how to write and check these pages.
- [Golden patterns](golden/): the code patterns new code follows, written for agents.
