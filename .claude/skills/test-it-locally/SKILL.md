---
name: test-it-locally
description: Test openlayer changes against the local devstack through the UI, openlayer CLI, and database. Use for local verification, agent-browser checks, local task or session creation, and devstack setup.
---

# Test It Locally

Test the changed behavior and its stored state, not just whether the app loads.

### Workflow

1. Inspect the worktree stack. Read the whole plaintext output: it includes routes (`auth` is the stack's Zitadel), ports, logs, generated env state, and an API health line. Sync only if it is missing or stale; `--compose --seed` is usually already done, then run `status` again.

```bash
bun --bun run devstack status
bun --bun run devstack sync --compose --seed
```

2. Use the `API healthcheck` line from the full `bun --bun run devstack status` output. `passed` means the app stack is ready; `failed` means it is not running.

3. If it failed, start openlayer in a tmux session that excludes the parent daemon's identity. This keeps the initial process and any later panes on the devstack's local identity. Use `openlayer:native` only when the native shell matters.

```bash
STACK_ID="$(bun --bun run devstack status --json | jq -r '.id')" && \
TMUX_SESSION="openlayer-$STACK_ID" && \
tmux new-session -d -s "$TMUX_SESSION" -c "$PWD" \
  "env -u DAEMON_IDENTITY -u OPENLAYER_DAEMON_EXPECTED_IDENTITY bun --bun run openlayer" && \
tmux set-environment -u -t "$TMUX_SESSION" DAEMON_IDENTITY && \
tmux set-environment -u -t "$TMUX_SESSION" OPENLAYER_DAEMON_EXPECTED_IDENTITY
tmux attach -t "$TMUX_SESSION"
```

Do not use `tmux set-environment -gu`; the tmux server is shared by other devstacks.

4. Open the worktree URL headless with a browser session and profile keyed by the devstack ID. The named session isolates the running agent-browser daemon, while the profile persists cookies, IndexedDB, and cache. Both are needed so multiple devstacks can run browser checks in parallel without sharing state. Do not use `--session-name`, the fixed `openlayer` profile, or a fixed localhost port.

```bash
DEVSTACK_STATUS="$(bun --bun run devstack status --json)" && \
export DEVSTACK_ID="$(jq -r '.id' <<<"$DEVSTACK_STATUS")" && \
export AGENT_BROWSER_SESSION="openlayer-$DEVSTACK_ID" && \
export AGENT_BROWSER_PROFILE="$HOME/.agent-browser/profiles/openlayer-$DEVSTACK_ID" && \
APP_URL="$(jq -r '.routes.ui' <<<"$DEVSTACK_STATUS")" && \
agent-browser open "$APP_URL" && agent-browser wait --load networkidle && agent-browser get url && agent-browser snapshot -i
```

Set `AGENT_BROWSER_SESSION` and `AGENT_BROWSER_PROFILE` from status at the start of each new shell call that runs agent-browser. All agent-browser commands in that call then target only this devstack. Do not run an unscoped `agent-browser close`, because it closes the default session rather than this stack's session.

If the URL is on `https://auth.<stack>.localhost/ui/v2/login/`, the app sent you to Zitadel Login UI v2. Sign in with the stack's test user from the root `.env`. Zitadel must be provisioned once per stack ([references/devstack.md](references/devstack.md), section Zitadel), and self-registration is off, so an operator creates that user first ([references/shared-test-user.md](references/shared-test-user.md)). Read the values without printing them, and refer to them by variable name in every `agent-browser` command. Never put a credential value in a command, response, screenshot, log, or committed file.

```bash
set -a
source .env
set +a
DEVSTACK_STATUS="$(bun --bun run devstack status --json)" && \
export DEVSTACK_ID="$(jq -r '.id' <<<"$DEVSTACK_STATUS")" && \
export AGENT_BROWSER_SESSION="openlayer-$DEVSTACK_ID" && \
export AGENT_BROWSER_PROFILE="$HOME/.agent-browser/profiles/openlayer-$DEVSTACK_ID" && \
test -n "$DEVSTACK_LOCAL_USER_EMAIL" && test -n "$DEVSTACK_LOCAL_USER_PASSWORD"
```

Source `.env` rather than extracting values with `grep` and `cut`. Shell parsing removes valid
wrapping quotes; text extraction keeps those quotes and sends them as part of the credential.

Login UI v2 asks for the login name (the email) on one page and the password on the next. Snapshot the login name page before entering credentials and take the ref of its login name text box (`@eN` below). After entering the email, use CSS selectors instead of refs and take no snapshot, because the password page shows the login name:

```bash
set -a
source .env
set +a
DEVSTACK_STATUS="$(bun --bun run devstack status --json)" && \
export DEVSTACK_ID="$(jq -r '.id' <<<"$DEVSTACK_STATUS")" && \
export AGENT_BROWSER_SESSION="openlayer-$DEVSTACK_ID" && \
export AGENT_BROWSER_PROFILE="$HOME/.agent-browser/profiles/openlayer-$DEVSTACK_ID" && \
APP_URL="$(jq -r '.routes.ui' <<<"$DEVSTACK_STATUS")" && \
test -n "$DEVSTACK_LOCAL_USER_EMAIL" && test -n "$DEVSTACK_LOCAL_USER_PASSWORD" && \
agent-browser fill @eN "$DEVSTACK_LOCAL_USER_EMAIL" && agent-browser press Enter && \
agent-browser wait "input[type=password]" && \
agent-browser find first "input[type=password]" fill "$DEVSTACK_LOCAL_USER_PASSWORD" && agent-browser press Enter && \
agent-browser wait --url "$APP_URL/**"
```

The first sign-in accepts the test user's invitation and opens `/`. Wait for the app URL, then snapshot the signed-in page. The shared profile keeps the resulting session for later runs. If login fails, collect the URL and browser errors, but do not snapshot or take a screenshot after entering either credential.

If either variable is missing, do not ask the user to send credentials in chat. Ask them to add the shared test account values to the root `.env`, or use the headed fallback below when the shared account itself needs repair:

```bash
DEVSTACK_STATUS="$(bun --bun run devstack status --json)" && \
export DEVSTACK_ID="$(jq -r '.id' <<<"$DEVSTACK_STATUS")" && \
export AGENT_BROWSER_SESSION="openlayer-$DEVSTACK_ID" && \
export AGENT_BROWSER_PROFILE="$HOME/.agent-browser/profiles/openlayer-$DEVSTACK_ID" && \
APP_URL="$(jq -r '.routes.ui' <<<"$DEVSTACK_STATUS")" && \
agent-browser close && agent-browser --headed open "$APP_URL"
# user logs in
agent-browser close
agent-browser open "$APP_URL" && agent-browser wait --load networkidle && agent-browser snapshot -i
```

Read [references/shared-test-user.md](references/shared-test-user.md) when setting up, rotating, or repairing the shared account.

5. Exercise the exact flow. Snapshot before each action, use `@eN` refs, and resnapshot after every page or DOM change. Check the UI result and the API or database end state.

```bash
DEVSTACK_STATUS="$(bun --bun run devstack status --json)" && \
export DEVSTACK_ID="$(jq -r '.id' <<<"$DEVSTACK_STATUS")" && \
export AGENT_BROWSER_SESSION="openlayer-$DEVSTACK_ID" && \
export AGENT_BROWSER_PROFILE="$HOME/.agent-browser/profiles/openlayer-$DEVSTACK_ID" && \
agent-browser snapshot -i
agent-browser click @e1
agent-browser snapshot -i
agent-browser screenshot "/tmp/openlayer-$DEVSTACK_ID-local.png"
```

On failure, set the stack-scoped session and profile in the same shell call, then run `agent-browser get url`, `agent-browser errors`, `agent-browser console`, and take a stack-scoped screenshot. Close only this stack's session when done:

```bash
DEVSTACK_STATUS="$(bun --bun run devstack status --json)" && \
export DEVSTACK_ID="$(jq -r '.id' <<<"$DEVSTACK_STATUS")" && \
export AGENT_BROWSER_SESSION="openlayer-$DEVSTACK_ID" && \
export AGENT_BROWSER_PROFILE="$HOME/.agent-browser/profiles/openlayer-$DEVSTACK_ID" && \
agent-browser get url && agent-browser errors && agent-browser console && \
agent-browser screenshot "/tmp/openlayer-$DEVSTACK_ID-failure.png"

agent-browser close
```

### Devstack

`status` reports the stack ID, routes, ports, log directory, generated env state, and API health. `sync --compose --seed` allocates the worktree stack, starts service containers, runs migrations, and turns on the instance settings local testing needs. Use `bun --bun run devstack help` for other commands.

Read more if needed: [references/devstack.md](references/devstack.md).

### agent-browser

Always set both `AGENT_BROWSER_SESSION=openlayer-<devstack-id>` and `AGENT_BROWSER_PROFILE=~/.agent-browser/profiles/openlayer-<devstack-id>` before agent-browser commands. `AGENT_BROWSER_SESSION` isolates the live daemon used by concurrent agents. `AGENT_BROWSER_PROFILE` persists the stack's cookies, IndexedDB, and cache across restarts. `--session-name` does not replace either one. A new devstack route may still need a fresh Login UI v2 sign-in, so use the shared test user flow above instead of opening a headed browser. Refs expire after page changes. Use `eval --stdin` for complex JavaScript or CSS injection.

Read more if needed: [`.claude/skills/agent-browser/SKILL.md`](../agent-browser/SKILL.md), [`.claude/skills/agent-browser/references/commands.md`](../agent-browser/references/commands.md), [`.claude/skills/agent-browser/references/authentication.md`](../agent-browser/references/authentication.md), and [`.claude/skills/agent-browser/references/snapshot-refs.md`](../agent-browser/references/snapshot-refs.md).

### Local CLI testing

Use `apps/cli` with `--local`, the only environment that reads origin overrides at run time. Point it at this worktree's routes, keep its saved login per stack with `OPENLAYER_HOME`, and trust the shared Caddy's internal CA:

```bash
DEVSTACK_STATUS="$(bun --bun run devstack status --json)" && \
export DEVSTACK_ID="$(jq -r '.id' <<<"$DEVSTACK_STATUS")" && \
export OPENLAYER_API_ORIGIN="$(jq -r '.routes.api' <<<"$DEVSTACK_STATUS")" && \
export OPENLAYER_SYNC_ORIGIN="$(jq -r '.routes.sync' <<<"$DEVSTACK_STATUS")" && \
export OPENLAYER_APP_ORIGIN="$(jq -r '.routes.ui' <<<"$DEVSTACK_STATUS")" && \
export OPENLAYER_HOME="$HOME/.openlayer/openlayer-$DEVSTACK_ID" && \
export NODE_EXTRA_CA_CERTS="$(caddy environ | sed -n 's/^caddy.AppDataDir=//p')/pki/authorities/local/root.crt"
bun --bun apps/cli/src/index.ts --local login
bun --bun apps/cli/src/index.ts --local api sync v2 online-hosts --limit 5
```

Set these variables in each shell call that runs the CLI.

`login` is a device flow: it prints a `https://auth.<stack>.localhost/ui/v2/login/device?user_code=...` URL and the code, then waits for approval. Run it where you can read its output while it waits, for example a tmux pane or a background shell with the same variables. Open the URL in this stack's agent-browser session, check that the page shows the same code, sign in as the test user as above, and approve. The test user must have signed in to the app once first, which accepts its invitation. It saves the login to `$OPENLAYER_HOME/session-local.json` (mode 0600), which holds a credential: never print it or copy it into the repository. `bun --bun apps/cli/src/index.ts --local logout` ends the session and stops the daemons launched from that login.

Create a task, upload its ticket, and launch a session with IDs from prior output:

```bash
bun --bun apps/cli/src/index.ts --local api tasks create --name "Task Name" --slug "task-slug" --default-working-directory "$PWD" --workflow-type outline_only --worktree-timing later
bun --bun apps/cli/src/index.ts --local api uploads upsert-text --task-id "TASK_ID" --file-name "ticket.md" --content "Ticket content here"
bun --bun apps/cli/src/index.ts --local api sessions launch --task-id '"TASK_ID"' --title '"Session Title"' --text "use the rpi:create-structure-outline skill" --working-directory "$PWD" --host-id "HOST_ID" --coding-agent claude --provider anthropic --model haiku --permissions-mode bypass
bun --bun apps/cli/src/index.ts --local api sync v2 sessions --task-id "TASK_ID" --limit 10
```

Workflow types: `rpi`, `outline_only`, `prd_tdd`, `oneshot`, or omit for freeform. Worktree timing: `now`, `later`, `never`.

Verify stored state directly when useful:

```bash
docker compose exec postgres psql -U postgres electric -c "SELECT s.id, s.status, t.workflow_type, t.worktree_timing FROM sessions s JOIN tasks t ON t.id = s.task_id WHERE s.id = 'SESSION_ID';"
```

Read more if needed: [references/local-cli-testing/SKILL.md](references/local-cli-testing/SKILL.md).

### Durable Streams Testing

The devstack will have a durable streams server running that streams for token streaming and `diff-files` and `diff-patches` are written to for the sync diff system.

While the code paths hit the durable streams server through the auth proxy because that is how code is forced to reach it in production, for local testing it is ok to request against the durable streams server directly.

TO do so you should understand what route is provided for the stream read/write or in the streamDB collection, and understand how the openlayer-electric-proxy maps that to a URL on the durable stream server.

The durable stream server can be interacted with programmatically using the durable streams CLI `@durable-streams/cli` which it is safe to be a dev dependency in the top-level package.json.

Reference: https://durablestreams.com/cli

`npx @durable-streams/cli <command> [option]` or `durable-streams <command> [option]`

- `--url <url>` - stream server URL
- `--auth` - not applicable
- `--json` - usually what we're looking at, shorthasnd for `--content-type application/json`

Read the webpage for detailed usage and subcommands - e.g. `create`, `read`, `write`
