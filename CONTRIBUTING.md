# Contributing

Bug reports, feature requests and feedback are welcome: [open an issue](https://github.com/thisisnotcamilo/openlayer/issues/new/choose). Before you write any pull request, open a [contribution proposal](https://github.com/thisisnotcamilo/openlayer/issues/new?template=3-contribution-proposal.yml) and wait until it is accepted. A pull request without an accepted proposal may be closed unread.

openlayer has one maintainer and is supported on a best-effort basis, with no promised response time. Everyone who takes part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Find your way around

openlayer is a [Turborepo](https://turborepo.com) monorepo that uses [Bun](https://bun.sh).

| Path | What it holds |
|---|---|
| `apps/openlayer-ui` | The app, as a web app and inside the desktop shells |
| `apps/openlayer-native` | The desktop app for macOS and Linux (Tauri) |
| `apps/openlayer-daemon` | The daemon that runs agent sessions on a host |
| `apps/cli` | The `openlayer` CLI, which also ships the daemon |
| `apps/openlayer-api` | The oRPC and Hono API, and its scheduled jobs |
| `apps/openlayer-electric-proxy` | The authorization proxy in front of [Electric](https://electric-sql.com) |
| `apps/openlayer-migrator` | The script that applies database migrations |
| `apps/openlayer-claude-code-plugin` | The Claude Code plugin that mirrors terminal sessions into openlayer |
| `apps/openlayer-claude-plugin` | The built-in `hl:` skills |
| `apps/openlayer-rpi-claude-plugin` | The `rpi:` Research-Plan-Implement skills |
| `apps/devstack` | A full local stack per worktree |
| `packages/` | Shared libraries. Each `package.json` description says what it holds |
| `contracts/` | The oRPC and Effect RPC contracts between the apps |
| `deploy/` | The self-hosted Compose stack |
| `docs/` | User docs, and the code patterns contributors follow in `docs/golden/` |

## Set up

You need [Bun](https://bun.sh) at the version `packageManager` in `package.json` names, Docker, and [Caddy](https://caddyserver.com) on your `PATH`. The local stack and its tests run Caddy. The checks also need Rust from [rustup](https://rustup.rs), which installs the version and components `rust-toolchain.toml` names, and on Linux the `libfontconfig1-dev` package. `bun run check:rust` needs [cargo-deny](https://github.com/EmbarkStudios/cargo-deny).

```
bun install
bun --bun run devstack sync --compose --seed
bun --bun run openlayer
```

`devstack sync` starts this worktree's containers and writes the stack's values into `.env`. `bun --bun run openlayer` starts the app at the URL that `bun --bun run devstack status` prints. Run `bun --bun run devstack help` for the other commands.

A build from source sends no telemetry or error reports. Errors go to the local logs.

Use `bun` for everything, never npm, pnpm or yarn. Add a dependency to the package that needs it (`cd apps/openlayer-ui && bun add ...`), not to the root. To let agents reuse browser sessions, run `./scripts/setup-agent-browser.sh` once.

## Checks

A pull request must pass:

```
bun --bun run check           # typecheck, oxlint + oxfmt (`bun run quality:fix` fixes most of it), and the repo, docs, Rust and generated-file checks
bun run test                  # unit tests, the tests that need Postgres, Electric and Durable Streams in Docker, then the Rust tests
```

No test may need a real API key.

Run `bun run githooks` once. It installs a pre-push hook that stops a push containing a private string.

## Pull requests

- Keep each one to one change, with tests for new behavior.
- Database changes: edit `packages/db/src/tables`, then run `bun run db:migrations:generate`. Do not write SQL migrations by hand.
- User-visible strings follow `.claude/skills/ui-copy/SKILL.md`. Docs follow the [docs style guide](docs/style-guide.md).

By sending a pull request, you agree to license your contribution under the [Apache License 2.0](LICENSE).

## Security issues

Do not open a public issue. See [SECURITY.md](SECURITY.md).
