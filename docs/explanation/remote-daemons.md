# How remote daemons work

openlayer splits the place you steer a session from the place it runs. You work in the web app or the desktop app, and a daemon on a host starts the coding agent there. That host can be a cloud VM, a shared build server, or a computer inside a private network. Put the daemon where the code, tools, credentials, and private services already are, and you can drive the work from a laptop or a phone. The price is trust: the agent gets everything the daemon's user can reach, so the user you run it as is the main security decision.

To set one up, follow [run a remote daemon](../guide/remote-daemons.md). For file paths, credential lifetimes, exit statuses, and outbound hosts, see the [daemon reference](../reference/daemon.md).

```mermaid
flowchart LR
  subgraph clients[Where you work]
    web[Web app]
    desktop[Desktop app]
  end
  subgraph instance[openlayer instance]
    api[API]
    sync[Sync]
    storage[(Object storage)]
  end
  subgraph host[Host]
    daemon[Daemon]
    agent[Claude Code or Codex session]
  end
  web -->|tasks and messages| api
  desktop -->|tasks and messages| api
  api -->|changes| sync
  sync -->|new work| daemon
  sync -->|session events| web
  sync -->|session events| desktop
  daemon -->|session events| api
  daemon -->|files| storage
  daemon -->|starts| agent
```

## Where sessions run

Every session runs under a daemon. The desktop app starts one on this device, so a desktop user has a host without doing anything. A remote daemon is the same program, started with `openlayer daemon launch` on another host, with no desktop app there.

Both kinds look the same to the API. You pick the host for a task in the composer.

`openlayer daemon launch` runs in the foreground. Over SSH, run it under systemd, `tmux`, or another supervisor so it survives your disconnect.

The browser can create sessions, watch them, and message the agent. Three features need the desktop app, because they read the disk in front of you:

- Workspace management and configuration editing.
- The embedded terminal.
- Directory autocomplete when you select a path.

## How work and events move

Apps and daemons talk only to the instance. An app calls the API, and the change reaches the right daemon through sync. The daemon reports session events to the API, and sync delivers them to every open app. Session files upload to object storage.

The daemon opens no port. A host behind NAT or a strict firewall works if it can make outbound HTTPS requests to the instance. The daemon sends no telemetry. Model traffic goes from the agent to its provider, or through [an LLM gateway](../guide/llm-gateways.md). [Outbound network access](../reference/daemon.md#outbound-network-access) lists every host.

## Sign-in and credentials

`openlayer login` uses a device code: you approve it in any browser, and the CLI saves the login in the user's home directory. The CLI talks only to your instance's API. There is no refresh token. The login lasts while you use it, up to the limit in [credential lifetime](../reference/daemon.md#credential-lifetime).

A launch token suits hosts without an interactive terminal. The CLI trades it for a credential for one daemon process and keeps that credential in memory. A restarted daemon needs a new token, or a saved login.

### Signing out stops daemons

Signing out ends the login and revokes every daemon credential and launch token that login minted. This holds for every way to sign out: `openlayer logout`, sign-out in the Claude Code plugin, and sign-out in the web app or the desktop app. Every daemon started from that login stops within about a minute, with a distinct [exit status](../reference/daemon.md#exit-status) so a supervisor does not restart it in a loop.

An expired login does not stop its daemons. Only an explicit sign-out does, so a long-running daemon does not die on a schedule, and you can still cut off every host at once.

## Security model

The daemon gives the agent the file and network access of the user that runs it. That includes sudo rights, the `docker` group, SSH keys, and Git credentials, if the user has them.

Before the daemon starts an agent or a setup command, it removes its credential variables and the systemd credential directory from the child's environment. The daemon's own environment holds no credential either. The desktop app passes it on standard input, and the systemd unit in the guide loads it with `LoadCredential=`.

Credential files are readable only by their owner. That stops other users on the host, not the agent, which runs as the same user and can read the saved login and the daemon credential file. Run the daemon as a dedicated user with only the access the sessions need. Treat launch tokens, saved logins, and mounted credential volumes as secrets.

## Persistence

A daemon keeps three kinds of state on the host: its credentials, its host ID, and the agent's own history. [Files on the host](../reference/daemon.md#files-on-the-host) lists each path.

The host ID matters most. openlayer binds each session to the host that runs it. A daemon that comes back without its host ID registers as a new host and does not pick up the old host's sessions.

### Containers

Credentials survive stopping and restarting the same container. They are lost when you remove and recreate it, unless they live on persistent storage. Set `OPENLAYER_HOME` to a mounted directory, and use the same environment and volume for `openlayer login` and `openlayer daemon launch`. `OPENLAYER_HOME` moves only the credentials. The host ID stays under `$HOME/.openlayer/openlayer/`, so persist that too.

The daemon never updates itself. To update the CLI in an image, rebuild the image, as in [update the daemon](../guide/remote-daemons.md#update-the-daemon).

### Disposable and suspended hosts

A host that suspends and resumes, for example a pod that comes back with the same disk, keeps its sessions if it keeps the credentials, the host ID, and `~/.claude/`. Claude Code resumes a conversation from its history in `~/.claude/`. openlayer stores Codex conversation state on the instance, so Codex needs no local files.

Suspend a host while its sessions wait for input. A waiting session survives a suspend of any length. A session that is running, or waiting for a tool approval, fails when the daemon stops responding for about two minutes. You can still send it a new message after the host comes back.

## Task files in the repository

The daemon links each task's files into the repository at `.openlayer/tasks/`. If Git does not already ignore that path, the daemon adds it to the repository's `.gitignore`. A repository or host image that ignores the path another way keeps `.gitignore` unchanged. [How openlayer tasks keep related work together](tasks.md) covers what syncs from that directory.

## Related pages

- [Run a remote daemon](../guide/remote-daemons.md)
- [Use remote hosts only](../guide/local-daemon.md)
- [Run a task on a remote daemon](../tutorials/remote-daemon.md)
- [Daemon reference](../reference/daemon.md)
