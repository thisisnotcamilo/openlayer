# openlayer-claude-code-plugin

The user guide is `README.md`. This file is for changing the plugin.

## Build

The marketplace installs this directory as it is in git, with no `node_modules`, so the MCP server and the CLI run from the committed `dist/server.js` and `dist/cli.js`. After changing `src/` or a `@openlayer/session-sdk-*` package, run `bun run --cwd apps/openlayer-claude-code-plugin build` and commit `dist/`. The root `bun run check` runs `build --check`, which fails when a fresh build differs from the committed `dist/`. `hooks/mod.ts` ships as source.

To load a checkout in Claude Code: build, then `claude --plugin-dir <repo>/apps/openlayer-claude-code-plugin`. `/openlayer login local` signs in to a local devstack.

## Test

`bun run check` in this directory runs `tsc --noEmit`, `node --test`, and `claude plugin validate .`. The tests start the real server and drive it over its socket as the mod does, against the mocks in `test/helpers`.

## How it works

Claude Code starts and stops both halves:

- `hooks/mod.ts`, the mod (a plugin hooks module, Claude Code 2.1.287 or later), runs inside Claude Code without Node. It reports prompts, turns, tool calls, and permission asks to the server. It runs what the server hands back: a web message (`$.prompt.submit`), a stop (`$.turn.abort`), `/compact`, or a slash command. It draws the footer, serves `/openlayer`, offers the openlayer tools, adds the task directory section to the system prompt, and removes `OPENLAYER_PAT` from the environment Bash commands get.
- `src/server.ts` is the plugin's MCP server and offers the model no tools. Claude Code passes it the configured URL as `OPENLAYER_URL`. It discovers the instance's origins, signs in, and heartbeats every 15 s as a mirror-only `agent:claude-code` host. It follows web messages and approvals, maps the transcript files to openlayer events, syncs the task directory, and sends the task diff.

The mod reaches the server on the Unix socket `<OPENLAYER_HOME>/claude-code/run/<Claude Code pid>.sock`. Plugin state lives in `<OPENLAYER_HOME>/claude-code/`, apart from the daemon's: `server.json` (the last discovery document), logins, the host id, one binding per session with transcript offsets, claims on web messages, and `logs/claude-code-openlayer.log`. The log records each call and its result, never a token or a message. `OPENLAYER_URL` wins over the cached `server.json`.

The mod offers `get_artifact_comments`, `update_artifact_comments`, `reply_to_artifact_comment`, `get_diff_comments`, `reply_to_diff_comment`, `update_diff_comments`, and `library_researcher` as `mcp__openlayer__*`, the names daemon sessions use. Calls in one session run in order, because a reply reopens a thread that a resolve in the same turn closed.

| File | Does |
|---|---|
| `hooks/mod.ts` | The mod |
| `src/server.ts` | The MCP server's entry: stdio, the socket, exit |
| `src/config.ts` | State paths, the log, the openlayer client, and origin discovery |
| `src/protocol.ts` | The messages between the mod and the server |
| `src/host.ts` | One Claude Code process: login, heartbeat, followers, sessions, `/openlayer` |
| `src/mirror.ts` | One session: link, outbox, status, approvals, task directory, diff |
| `src/mapper.ts` | Transcript lines to openlayer events, as openlayer-daemon sends them |
| `src/transcript.ts` | Reads transcript files from saved byte offsets |
| `src/status.ts` | The footer and `/openlayer status` |
| `src/cli.ts` | `login`, `logout`, `status [channel]` for a shell |
| `scripts/build.ts` | Bundles the server and the CLI into `dist/`; `--check` finds a stale bundle |
