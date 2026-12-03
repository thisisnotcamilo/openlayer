---
name: local-cli-testing
description: Guide local openlayer CLI login and create local test tasks and sessions
---

# Local CLI Testing

Test openlayer API flows through `apps/cli` without the UI.

## Point the CLI at the stack

Use `--local`. It is the only environment that reads `OPENLAYER_API_ORIGIN`, `OPENLAYER_SYNC_ORIGIN` and `OPENLAYER_APP_ORIGIN` at run time. The default environment exists only when the build baked all three of its origins. The devstack serves https through the shared Caddy with an internal CA, so Bun needs that CA's root certificate. `OPENLAYER_HOME` keeps this stack's saved login apart from other stacks (the default is `~/.openlayer/openlayer`).

Run this at the start of each shell call that runs the CLI:

```bash
DEVSTACK_STATUS="$(bun --bun run devstack status --json)" && \
export DEVSTACK_ID="$(jq -r '.id' <<<"$DEVSTACK_STATUS")" && \
export OPENLAYER_API_ORIGIN="$(jq -r '.routes.api' <<<"$DEVSTACK_STATUS")" && \
export OPENLAYER_SYNC_ORIGIN="$(jq -r '.routes.sync' <<<"$DEVSTACK_STATUS")" && \
export OPENLAYER_APP_ORIGIN="$(jq -r '.routes.ui' <<<"$DEVSTACK_STATUS")" && \
export OPENLAYER_HOME="$HOME/.openlayer/openlayer-$DEVSTACK_ID" && \
docker exec devstack-caddy cat /data/caddy/pki/authorities/local/root.crt > /tmp/openlayer-caddy-root.crt && \
export NODE_EXTRA_CA_CERTS=/tmp/openlayer-caddy-root.crt
```

If Caddy runs as a host process rather than the `devstack-caddy` container, its root certificate is `pki/authorities/local/root.crt` under the directory that `caddy environ` prints as `caddy.AppDataDir`. Alternatively, trust that CA in the system store and set `NODE_USE_SYSTEM_CA=1`.

## Login (Interactive)

`login` is the API's device flow. It needs a provisioned Zitadel and a test user who has signed in to the app once, which accepts its invitation; see [shared-test-user.md](../shared-test-user.md).

```bash
bun --bun apps/cli/src/index.ts --local login
```

It prints `Open this URL to sign in:` with `https://auth.<stack>.localhost/ui/v2/login/device?user_code=...`, then `Check that the page shows the code <code>.`, and waits for approval. Run it where you can read its output while it waits, or ask the user to run it. The approver opens the URL, checks the code, signs in on Login UI v2 (login name, then password), and approves. When the stack's agent-browser session approves, follow the sign-in steps and credential rules in the main Test It Locally skill.

The CLI then prints `Authenticated as <email>`. It saves the login to `$OPENLAYER_HOME/session-local.json` (mode 0600 in a 0700 directory). That file holds a credential: never print it, paste it, or copy it into the repository.

Sign out with `bun --bun apps/cli/src/index.ts --local logout`. It ends the session and clears the saved login, and the daemons launched from that login stop within about a minute.

Verify:

```bash
bun --bun apps/cli/src/index.ts --local api sync v2 online-hosts --limit 5
```

## Create Task

```bash
bun --bun apps/cli/src/index.ts --local api tasks create \
  --name "Task Name" \
  --slug "task-slug" \
  --default-working-directory "$PWD" \
  --workflow-type outline_only \
  --worktree-timing later
```

Workflow types: `rpi`, `outline_only`, `prd_tdd`, `oneshot` (omit for freeform)
Worktree timing: `now`, `later`, `never`

## Upload Artifact

```bash
bun --bun apps/cli/src/index.ts --local api uploads upsert-text \
  --task-id "TASK_ID" \
  --file-name "ticket.md" \
  --content "Ticket content here"
```

## Launch Session

```bash
bun --bun apps/cli/src/index.ts --local api sessions launch \
  --task-id '"TASK_ID"' \
  --title '"Session Title"' \
  --text "use the rpi:create-structure-outline skill" \
  --working-directory "$PWD" \
  --host-id "HOST_ID" \
  --coding-agent claude \
  --provider anthropic \
  --model haiku \
  --permissions-mode bypass
```

## Inspect Results

```bash
bun --bun apps/cli/src/index.ts --local api sync v2 sessions --task-id "TASK_ID" --limit 10
```

SQL for debugging:

```bash
docker compose exec postgres psql -U postgres electric -c \
  "SELECT s.id, s.status, t.workflow_type, t.worktree_timing FROM sessions s JOIN tasks t ON t.id = s.task_id WHERE s.id = 'SESSION_ID';"
```

## Troubleshooting

- A TLS or certificate error → `NODE_EXTRA_CA_CERTS` is unset or does not point at Caddy's root certificate
- ``Not logged in. Run `openlayer --local login` first.`` → log in with the same `OPENLAYER_HOME`
- `Login failed: this account has no openlayer user` → create the user with `make-admin` ([shared-test-user.md](../shared-test-user.md))
- Login says the account is not a member → sign in to the app once, which accepts a pending invitation, then log in again; without an invitation, an admin invites the person first
- Sign-in answers 503 → provision the stack's Zitadel and restart the API ([devstack.md](../devstack.md), section Zitadel)
- No online host → start the stack (`bun --bun run openlayer` runs the dev daemon with `DAEMON_IDENTITY`), or run `bun --bun apps/cli/src/index.ts --local daemon launch` in another pane; it uses the saved login, or a launch token piped in with `printf '%s\n' <token> | OPENLAYER_LAUNCH_TOKEN_STDIN=1 bun --bun apps/cli/src/index.ts --local daemon launch`, and stops when that login signs out
- Session stays queued → verify `--host-id` is online
