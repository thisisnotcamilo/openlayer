# Devstack Reference

Devstack gives each worktree its own containers, ports, routes, generated env block, seed data, and logs.

```bash
bun --bun run devstack help
bun --bun run devstack status
bun --bun run devstack status --json
bun --bun run devstack sync --compose --seed
bun --bun run devstack down --dry-run
```

`status` uses this worktree's `.devstack.json`. Pass `--stack <id>` to target another registered stack. Without a local stack, `status` lists all registered stacks.

Useful JSON fields:

```text
id
composeProject
routes.ui
routes.api
routes.sync
ports.postgres
logDirectory
apiHealth.status
```

Start the app processes after sync:

```bash
STACK_ID="$(bun --bun run devstack status --json | jq -r '.id')"
tmux new-session -d -s "openlayer-$STACK_ID" -c "$PWD" \
  "env -u DAEMON_IDENTITY -u OPENLAYER_DAEMON_EXPECTED_IDENTITY bun --bun run openlayer"
tmux set-environment -u -t "openlayer-$STACK_ID" DAEMON_IDENTITY
tmux set-environment -u -t "openlayer-$STACK_ID" OPENLAYER_DAEMON_EXPECTED_IDENTITY
tmux attach -t "openlayer-$STACK_ID"
```

Use `bun --bun run openlayer:native` instead only when testing the native shell. `bun --bun run openlayer` starts Caddy, daemon, API, Electric proxy, and UI. Services reload as files change.

The daemon authenticates with a daemon credential from the stack's credential ledger. After `sync --seed`, mint one and append it to `.env` before starting the app processes:

```bash
bun --bun run devstack daemon-credential >> .env
```

It prints `DAEMON_IDENTITY=olh_...` for `dev-daemon@openlayer.localhost` (pass `--email` for another person), an admin member that the command seeds when missing. Mint a new one after `down` removes the stack's database.

## Multiple stacks

Stacks run in parallel. Each worktree gets its own containers and ports, but they all share one
Caddy host process (`caddy run --config ~/.openlayer/dev/Caddyfile.generated`), which serves every
stack's routes from that file. `sync` regenerates that file with the routes of every
registered stack, so bringing up your stack does not take anyone else's down.

**Never stop another worktree's stack, its tmux session, or the shared Caddy to free a port.** You do
not need to, and another agent may be working in that worktree. A port conflict is not a reason to
tear down someone else's stack.

If your routes do not resolve, ask Caddy what it is actually serving rather than inferring from
`ps`, since several containers run Caddy internally and a process listing does not tell you who owns
the listeners:

```bash
curl -s http://localhost:2019/config/
```

If your stack's hostnames are missing from that output, the shared Caddy has not picked up the
current generated config; re-run `bun --bun run devstack sync`.

The current devstack setup supports multiple devstacks in parallel OR a single worktree/checkout running in a non-devstack mode, because each rely on a specific different Caddy setup. Running one worktree _without_ a devstack will make it impossible to run any devstack. The devstack caddy can service all devstack checkouts.

If you get caddy port conflict errors, it is likely either:

1. your current checkout/worktree is configured for devstack, and you have a non-devstack service holding the caddy ports
2. your current checkout/owrktree is _not_ configured for devstack, and the devstack caddy is holding those ports

devstack status or checking .devstack.json can confirm which of those is the case

Read logs from the path shown by `status`. Local process logs use `-local-` names. Check API readiness by reading the full plaintext status output; its `API healthcheck` line says whether the stack is running:

```bash
bun --bun run devstack status
```

Query the stack database through Compose:

```bash
docker compose exec postgres psql -U postgres electric -c 'SELECT now();'
```

`sync --compose --seed` mutates local state. `down` removes the selected stack's containers; preview it with `--dry-run` and do not run it as part of normal testing.

## Zitadel

Each stack runs Zitadel (API and Login UI v2) in its Compose project, in its own `zitadel` database and non-superuser role on the stack's Postgres. Caddy serves it at `routes.auth` (`https://auth.<stack>.localhost`): `/ui/v2/login*` goes to the Login UI, everything else to the API over h2c. The `.env` block carries `ZITADEL_ISSUER`, `ZITADEL_INTERNAL_URL` and `ZITADEL_PROVISIONING_FILE` for the API. Self-registration is off from the first start.

`sync --compose` starts Compose only when the stack's Postgres is not running. For a stack that was already running before Zitadel existed, run `docker compose up -d`.

Provision a fresh Zitadel once, then restart the API so it reads the result. Provisioning stays a manual step rather than part of `sync`, because `sync` must not block on Zitadel's first start or fail while Zitadel is slow, the verify run brings a fresh stack up and down each time, a stack needs it only once in its lifetime, and running it from `sync` would read the IAM_OWNER PAT on every sync. The script is idempotent and never prints secrets; it writes client ids and the service-account secret to `ZITADEL_PROVISIONING_FILE` (mode 0600):

```bash
docker compose exec -T zitadel-login cat /zitadel/bootstrap/provisioner.pat \
  | ZITADEL_PROVISIONER_PAT_FILE=/dev/stdin bun --env-file=.env scripts/provision-zitadel.ts
```

Until that file exists the API logs a warning that names this command, and sign-in answers 503; everything else works.

The API and the Electric proxy read the `openlayer_session` cookie only on requests from `APP_ORIGIN` or an origin in the comma-separated `OPENLAYER_ALLOWED_ORIGINS`, and answer CORS for the same origins. The `.env` block sets `OPENLAYER_SESSION_COOKIE_DOMAIN=<stack>.localhost` so the cookie the API sets also reaches the proxy at `sync.<stack>.localhost`, and `OPENLAYER_ALLOWED_ORIGINS=tauri://localhost`, the webview origin of a packaged desktop app (Tauri 2 on macOS and Linux). The desktop app keeps a bearer in the OS keychain, so it needs only the CORS answer. `tauri dev` loads the UI from `APP_ORIGIN` instead.

Run the Zitadel contract test against the stack (it is skipped without `ZITADEL_CONTRACT_URL`):

```bash
umask 077 && PAT_FILE=$(mktemp)
docker compose exec -T zitadel-login cat /zitadel/bootstrap/login-client.pat > "$PAT_FILE"
set -a && . ./.env && set +a
(cd packages/identity && ZITADEL_CONTRACT_URL=$ZITADEL_ISSUER ZITADEL_CONTRACT_INTERNAL_URL=$ZITADEL_INTERNAL_URL \
  ZITADEL_CONTRACT_PROVISIONING_FILE=$ZITADEL_PROVISIONING_FILE ZITADEL_CONTRACT_LOGIN_CLIENT_PAT_FILE=$PAT_FILE \
  bun --env-file=../../.env vitest run test/zitadel.contract.test.ts)
rm -f "$PAT_FILE"
```

Login UI v2 caches login settings: after changing the login policy, restart it with `docker compose restart zitadel-login`.

Self-registration is off, so create the first administrator with the operator command, which prints a setup link to set the password:

```bash
cd apps/openlayer-api && bun --env-file=../../.env src/openlayer-admin.ts make-admin you@example.com
```

The same command promotes or reactivates an existing person (see `deploy/README.md`). The API image runs it as `openlayer-admin`.
