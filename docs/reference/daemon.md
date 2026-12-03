# Daemon

The files, credentials, exit statuses, environment variables, and network access of a daemon that the CLI starts with `openlayer daemon launch`. The sources are `apps/cli/src` and `apps/openlayer-daemon/src`. Lifetimes are in `packages/identity/src/policy.ts`. To run a daemon, see [Run a remote daemon](../guide/remote-daemons.md).

## Files on the host

`~` is the home directory of the user that runs the daemon.

| Path | Holds | Written by | Moved by |
|---|---|---|---|
| `~/.openlayer/openlayer/session-<environment>.json` | The saved login. `<environment>` is `prod` for an instance build | `openlayer login` | `OPENLAYER_HOME` |
| `~/.openlayer/openlayer/host_id` | The host ID. Without it, the host registers as a new host | The CLI, on first use | Nothing. `OPENLAYER_HOME` does not move it |
| `~/.openlayer/openlayer/daemon-credential` | The daemon credential that the shipped systemd unit loads | `openlayer daemon credential`, redirected to the file | The `LoadCredential=` line of the unit |
| `~/.openlayer/openlayer/logs/` | Daemon logs as `openlayerd-*.jsonl`, `error-openlayerd-*.jsonl`, and `effect-openlayerd-*.jsonl`, plus `workspace-setup/` and `codex-provider-logs.jsonl` | The daemon | `OPENLAYER_STATE_DIR`, `LOG_BASE` |
| `~/.openlayer/openlayer/artifacts/<task-id>/` | Task artifacts | The daemon | `OPENLAYER_STATE_DIR` |
| `~/.openlayer/openlayer/daemon-locks/` | One lock per user, host ID, and environment, so a second daemon for the same three does not start | The daemon | `OPENLAYER_STATE_DIR` |
| `~/.openlayer/repos/` | Clones of the repositories that tasks use | The daemon | `OPENLAYER_MANAGED_REPOSITORY_ROOT` |
| `~/.openlayer/workspaces/<task-slug>/<repository>/` | Task worktrees | The daemon | `pathTemplate` in [workspace config](workspace-config.md) |
| `.openlayer/tasks/<task-slug>` in the session's working directory | A symlink to the task's artifacts directory. If Git does not ignore `.openlayer/tasks/`, the daemon appends it to `.gitignore` | The daemon | Nothing |
| `~/.openlayer/openlayer/servers/<server-id>/` | The state directory of a daemon that the desktop app starts, one per server | The desktop app | Nothing |

The CLI creates `session-<environment>.json` readable by its owner only, in a directory only the owner can open.

## Credential lifetime

| Credential | Kept | Lifetime | Ends early when |
|---|---|---|---|
| CLI login | `session-<environment>.json` | 30 days after its last use, 90 days at most | You run `openlayer logout`, or the login is ended elsewhere. A CLI command that finds it ended deletes the file |
| Web or desktop app login | The browser or the app | 7 days after its last use, 90 days at most | You sign out |
| Launch token | Nowhere on the host | Works once, within 24 hours, and never past the login that created it | The login that created it signs out |
| Daemon credential | `daemon-credential`, or memory only when it came from a launch token | No fixed end. It ends 14 days after its last use | The host is revoked with **Revoke host** in **Settings**, **Hosts**. The login that minted it signs out, in the CLI, the Claude Code plugin, the web app, or the desktop app. Its user is no longer an active member. An admin runs `openlayer-admin revoke-all` |

A login that expires does not end the daemon credentials it minted. Only a sign-out does.

| Timing | Value |
|---|---|
| Heartbeat from a running daemon | Every 15 seconds |
| openlayer marks a host stale | After 120 seconds without a heartbeat |
| A daemon stops after its credential ends | Within about a minute |

## Exit status

| Status | Meaning |
|---|---|
| `0` | A daemon is already running for this user, host, and environment. The CLI prints "A daemon is already running for this user, host, and stage" |
| `1` | The launch failed, or the API answered 403. The daemon prints the reason on standard error |
| `77` | The API or the sync proxy answered 401 on every request, at least 3 times over at least 30 seconds, including at startup. The credential was revoked, its login signed out, it went unused for 14 days, or its user is no longer an active member. The daemon prints the reason on standard error |

The shipped unit `deploy/host/systemd/openlayer-daemon.service` sets `Restart=on-failure`, `RestartSec=5`, and `RestartPreventExitStatus=77`.

## Environment variables

| Variable | Read by | Effect |
|---|---|---|
| `OPENLAYER_HOME` | CLI | Directory of `session-<environment>.json`. Default `~/.openlayer/openlayer` |
| `OPENLAYER_LAUNCH_TOKEN_STDIN` | CLI | `1` reads a launch token from standard input, for `openlayer daemon launch` and `openlayer daemon credential` |
| `OPENLAYER_DAEMON_CREDENTIAL_STDIN` | CLI | `1` reads a daemon credential from standard input, for `openlayer daemon launch` |
| `CREDENTIALS_DIRECTORY` | CLI | Set by systemd. The CLI reads the credential `daemon-credential` or the launch token `launch-token` from it. It takes priority over standard input |
| `OPENLAYER_DAEMON_TOKEN` | CLI | A daemon credential, read when neither systemd nor standard input supplies one |
| `OPENLAYER_STATE_DIR` | Daemon | State directory for logs, artifacts, and locks. Default `~/.openlayer/openlayer` |
| `LOG_BASE` | Daemon | Log directory. Default `logs/` in the state directory |
| `OPENLAYER_MANAGED_REPOSITORY_ROOT` | Daemon | Directory of repository clones. Default `~/.openlayer/repos` |

Before the daemon starts an agent or a setup command, it removes `DAEMON_IDENTITY`, `OPENLAYER_DAEMON_TOKEN`, `OPENLAYER_DAEMON_EXPECTED_IDENTITY`, `OPENLAYER_DAEMON_CREDENTIAL_STDIN`, `OPENLAYER_LAUNCH_TOKEN_STDIN`, `OPENLAYER_PAT`, and `CREDENTIALS_DIRECTORY` from its own environment. For provider variables, see [environment variables](environment-variables.md).

## Outbound network access

| Destination | Used for |
|---|---|
| The instance's API, sync, and app origins | All daemon traffic. The CLI build has them built in. The self-hosting guide lists them under [name, DNS and TLS](../../deploy/README.md#name-dns-and-tls) |
| The instance's S3 origin | Artifact uploads |
| `api.github.com` and your Git remotes | Pull requests, issues, and Git operations |
| The Anthropic API, Amazon Bedrock, or your gateway | Claude Code sessions, and the other hosts Claude Code needs |
| `chatgpt.com` and `auth.openai.com`, or your custom endpoint | Codex sessions |

`openlayer login` needs only the API origin. The browser that approves the code opens the instance's sign-in page on the auth origin.
