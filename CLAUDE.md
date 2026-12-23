# openlayer monorepo

A TurboRepo + Bun monorepo. Workspaces live in `apps/`, `contracts/`, and `packages/`; run `ls` on them for the full set. Several apps and packages carry their own `CLAUDE.md`.

## Repository map

Core apps:

* `openlayer-api` - oRPC + Hono API. It also runs the scheduled jobs (stale-daemon sweep, snapshot retention) in `src/scheduled-jobs`.
* `openlayer-ui` - TanStack Router + TanStack DB app; reads Electric SQL through the electric proxy and calls the API.
* `openlayer-native` - Tauri wrapper for `openlayer-ui`.
* `openlayer-daemon` - Bun daemon that runs coding-agent processes, driven by Postgres changes synced through Electric.
* `openlayer-electric-proxy` - Hono authorization proxy for Electric SQL.
* `openlayer-migrator` - script that applies database migrations; the compose `migrate` service and devstack both run it.
* `devstack` - per-worktree local stack (containers, ports, Caddy routes).
* `openlayer-rpi-claude-plugin` - source of the `rpi:*` Research-Plan-Implement skills. The installed copies under `~/.openlayer/openlayer/` are build output; edit skills here.
* `openlayer-claude-code-plugin` - Claude Code plugin that mirrors sessions a user starts into openlayer. The root `.claude-plugin/marketplace.json` installs it from the committed `dist/` bundle; run `bun run --cwd apps/openlayer-claude-code-plugin build` after changing it or a `session-sdk-*` package.

Docs live in `docs/` as plain markdown: user guides, plus `docs/golden/` for the code patterns to follow. `bun run check:docs` checks their links, prose, and reference coverage.

Contracts:

* `openlayer-api-contract` - isomorphic oRPC contracts; OpenAPI routes are generated from the route hierarchy. It exports TWO contracts: the daemon contract (daemon -> API) and the API contract (UI -> API). They use different authorization middlewares in `openlayer-api`, so a procedure belongs to exactly one side.
* `openlayer-electron-rpc` - Effect Schema types for desktop host data used by the `openlayer-ui` Tauri adapters. The name predates the removal of the Electron host.

Packages worth knowing:

* `db` - isomorphic Drizzle schemas with no driver; each app provides its own connection.
* `ui` - shadcn/ui + Tailwind component library shared by the UI apps.
* `logger` - pino-style logger with browser, Bun, and Node transports.
* `sync` - TanStack DB collection sync for Electric SQL.
* `test-fixtures` - factories and Docker utilities for test data and Electric test contexts.
* `session-sdk-*` - session-side client libraries; each `package.json` description says what it covers.

## Testing your changes

```
bun --bun run typecheck                                        # whole repo
bun --bun run typecheck --filter @openlayer/openlayer-api     # one package (turbo filter by package.json name)
bun --bun run quality                                          # oxlint (errors only) + oxfmt; `quality:fix` applies fixes
bun --bun run check                                            # typecheck, quality, check:repo, check:docs, check:rust, check:generated
bun run test                                                   # default test flow for agents: test:unit, test:services, test:rust
VERBOSE=1 bun run test:unit                                    # stream the output; works on every wrapper
```

`check`, `test`, `verify:fresh-clone`, and the other heavy commands queue behind one machine-wide lock (`scripts/heavy-lock.sh`), because two at once exhaust a 16 GB laptop; a run may wait for another worktree's run to finish.

These wrappers print one success line and show output only on failure, so they are safe for your context. Use them for lint and format checks. `quality` hides warnings; to read them for one area, lint that path, e.g. `bunx oxlint apps/openlayer-ui/src/<dir>`.

Packages that need test containers (the API, the electric proxy, test fixtures, and others) are tested only through `bun run test:services`, which starts the services, waits, runs those tests, and cleans up. This overrides any direct test command in a plan, outline, or ticket.

CI (`.github/workflows/ci.yml`) runs `check`, `test`, and `build` on every push to main and every pull request, as parallel jobs on Linux.

Not part of `check`, `test`, or CI: `test:e2e` (Playwright against a running devstack; `bun run test:e2e --repeat-each=10` hunts flakes), `test:rust:slow` (render fidelity, timing budgets, advisories), `test:native` (the desktop app's Rust crate), and `verify:fresh-clone`. `bun run githooks` installs the pre-push hook, which runs `check:denylist`: a private string is public once pushed.

Run test and typecheck commands bare. The bash tool spools long output to a file and returns its path; grep that file instead of piping the command through `head`, `tail`, or `grep`, so you never rerun a slow command to filter it differently.

Parallelism is capped for a 16 GB laptop (see `OPENLAYER_CHECK_CONCURRENCY`, `VITEST_MAX_WORKERS`, `GOMAXPROCS` in `package.json` and `scripts/`). On a larger machine raise them per run, e.g. `OPENLAYER_CHECK_CONCURRENCY=8 bun run typecheck`.

## Database migrations

<important if="changes touch packages/db/src/tables">
- Generate with `bun run db:migrations:generate`; drizzle-kit writes the SQL file. Write no SQL migration files by hand.
- Apply locally with `bun apps/openlayer-migrator/index.js packages/db/drizzle` (devstack runs the same on sync). Production applies them through the same migrator in the compose `migrate` service.
- Indexing: prefer a few multi-column B-tree indexes led by the column authorized queries always filter by equality (`user_id` or `resource_owner_user_id` for per-user reads, `task_id` for task children, `host_id` for host rows); later columns stay reachable through PG18 skip scan. Do not add an index whose leading columns repeat the primary key, a unique constraint, or another index. Keep a single-column index only where an FK `ON DELETE` action needs it. Exemplars: `commits.ts`, `pull-requests.ts`.
</important>

## Local stack and debugging

<important if="you need the local stack, its logs, its database, or a browser against it">
- Assume the dev server is already running: `openlayer-ui` on `localhost:3000`.
- Query the dev database with `docker compose exec postgres psql -U postgres electric -c 'QUERY'`.
- Logs: `bun --bun run devstack status` prints the stack's log dir. Local dev servers use a `-local-` naming scheme.
- To test openlayer locally, use the `test-it-locally` skill. Run agent-browser with `--profile ~/.agent-browser/profiles/openlayer` unless the route is unauthenticated; launch `--headed` only for the user to log in, then return to headless.
- When asked to add CLI verification steps to an outline or plan, read `.claude/skills/test-it-locally/SKILL.md` and write the "automated verification" steps as "use the test-it-locally skill and test <behavior> and <database end state>".
</important>

<important if="the user mentions devstack or asks you to get the devstack running">
Start with `bun --bun run devstack help`. After syncing with `--compose --seed`, run `bun --bun run openlayer` (or `bun --bun run openlayer:native` for the native app) in a new tmux window.

Every worktree runs its own stack, and all stacks share one Caddy host process (`caddy run --config ~/.openlayer/dev/Caddyfile.generated`), not a container. Touch only your own worktree's stack: leave other stacks, their tmux sessions, and the shared Caddy running, since another agent may be using them. The test-it-locally skill's devstack reference shows how to check what Caddy serves.
</important>

## Worktrees

Create one with `./scripts/create_worktree.sh <worktree-name> <branch-name>`. Use the Linear branch name when there is a ticket (the branch name that `mcp__linear__get_issue` returns), otherwise `ENG-XXXX-two-words`, or three short words when there is no ticket. Remove one with `./scripts/cleanup_worktree.sh <worktree-name-or-path>`; it deletes the branch only when it is merged. `bun run clean` previews removing agent leftovers (`.claude/worktrees`, `worktree-agent-*` branches, devstacks whose worktree is gone) that main already holds; add `-- --apply` to delete them.

## Task documents

When openlayer runs you on a task, `.openlayer/tasks/TASKSLUG` is a symlink to that task's documents. Explore it with `Bash(ls ...)`; the Grep, Glob, and Search tools do not follow symlinks.

## Linear

Use the Linear MCP tools for tickets (`mcp__linear__get_issue`, `mcp__linear__list_issues`, `mcp__linear__save_comment`). `get_issue` leaves out the discussion, so read it with `mcp__linear__list_comments`. When a ticket description contains images, pass its markdown to `mcp__linear__extract_images` and look at them.

## Dependencies and environment

* Install a dependency only in the workspace that uses it: `cd apps/openlayer-ui && bun add ...`. To update to latest, check the version with `bun pm view PACKAGE_NAME`, then `bun add PACKAGE_NAME@VERSION`.
* For up-to-date library docs, use `mcp__openlayer__library_researcher` when it is available, including when the user says "use context7".

<important if="you need environment variables or .env files">
`bun --bun` loads the root `.env` automatically. All env vars live in the root `.env`; `packages/db` is the only workspace with its own. The root `.env` holds secrets, so append without reading it: `echo "KEY=VALUE" >> .env`. A key a deployed instance needs also goes in `deploy/openlayer.env.example`.
</important>

## Git

<important if="you are fixing a previous commit or doing a quick follow-on">
Make a new commit. Use `git commit --amend` only when the user asks for it.
</important>

## Skills

<important if="you are editing, reviewing, or planning .stories.tsx files">
Use the `/storybook` skill first; it defines the Pure/ShellDemo/Wired taxonomy and the mock-up anti-patterns. To have the user run storybook, give `cd DIR && bun --bun run storybook`.
</important>

<important if="you are using the rpi:create-plan skill">
Write validation steps with the commands in "Testing your changes": `bun --bun run typecheck`, `bun --bun run quality`, `bun run test`.
</important>

## UI copy

<important if="you are writing or changing any user-visible string: button, menu item, dialog, toast, banner, empty state, placeholder, helper text, tooltip, aria-label, status label, or error message">
Use the `ui-copy` skill (`.claude/skills/ui-copy/SKILL.md`) before writing the string. The short version: sentence case everywhere, no exclamation marks, no "please", no company "we" (the composer's "what should we build" stays), the product is openlayer, lowercase (never Openlayer or OpenLayer), the AI is "the agent", the machine is a "host" and the process a "daemon", errors are `Could not <verb> <object>` plus what is true now and what to do, and `error.message` is never a toast title.
</important>
