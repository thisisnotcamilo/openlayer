# Environment variables

The variables that route Claude Code and Codex sessions through a provider or a gateway, and where the desktop app and the daemon get them. The sources are `apps/openlayer-native/src/shell_env.rs`, `apps/openlayer-native/src/daemon.rs`, `apps/openlayer-daemon/src/effects/services/claude-sessions/query-options.ts`, and the `@humanlayer/codelayer` package. For the daemon's own variables, see [daemon](daemon.md#environment-variables).

## How the desktop app reads your shell

| Step | Behavior |
|---|---|
| Shell | `$SHELL`, or `/bin/zsh` when `SHELL` is unset |
| Command | `$SHELL -l -c env`: a login shell that is not interactive |
| Files read by zsh | `~/.zshenv`, `~/.zprofile`, `~/.zlogin`. Not `~/.zshrc` |
| Files read by bash | `~/.bash_profile`, or `~/.bash_login`, or `~/.profile`. Not `~/.bashrc` |
| When | Once per app process. A change takes effect after you quit and reopen the app |
| Result | The daemon that the app starts gets the captured environment. The shell inherits the app's own environment, and `open`, Finder, and the Dock start the app without your terminal's variables |
| On failure | The daemon gets the app's own environment |

A daemon started with `openlayer daemon launch` gets the environment of the shell or service that runs it.

## How a session gets its environment

| Coding agent | Environment |
|---|---|
| Claude Code | The daemon's environment, on top of openlayer's defaults, so a daemon variable replaces a default. Claude Code also reads the `env` block of `~/.claude/settings.json`, `.claude/settings.json`, and `.claude/settings.local.json` |
| Codex | Codex runs inside the daemon and reads the daemon's environment |

## Variables

| Variable | Read by | Effect |
|---|---|---|
| `CLAUDE_CODE_USE_BEDROCK` | Claude Code | `1` sends model calls to Amazon Bedrock |
| `AWS_REGION` | Claude Code | Bedrock region |
| `AWS_PROFILE` | Claude Code | AWS credentials profile for Bedrock |
| `AWS_BEARER_TOKEN_BEDROCK` | Claude Code | Bedrock API key |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` | Claude Code | Model ID for the `OPUS` alias |
| `ANTHROPIC_DEFAULT_SONNET_MODEL` | Claude Code | Model ID for the `SONNET` alias |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | Claude Code | Model ID for the `HAIKU` alias |
| `ANTHROPIC_DEFAULT_FABLE_MODEL` | Claude Code | Model ID for the `FABLE` alias |
| `ANTHROPIC_BASE_URL` | Claude Code | Base URL of the Anthropic API or a gateway |
| `ANTHROPIC_AUTH_TOKEN` | Claude Code | Credential sent to the gateway |
| `ANTHROPIC_CUSTOM_HEADERS` | Claude Code | Extra request headers, one `Name: Value` per line |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | Claude Code | `1` turns off calls that sessions do not need |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | Claude Code | Outbound proxy, and hosts that skip it |
| `CLAUDE_CODE_EFFORT_LEVEL` | Claude Code | Set by the daemon to the session's effort, or `high` when the session has none. A value in the daemon's environment replaces it |
| `CODELAYER_CODEX_BASE_URL` | Codex | Responses API base URL or full `/responses` URL. HTTPS, or HTTP to a loopback host. No user, password, query, or fragment. Required when any `CODELAYER_CODEX_*` variable is set |
| `CODELAYER_CODEX_API_KEY` | Codex | API key for the custom endpoint. Required when any `CODELAYER_CODEX_*` variable is set |
| `CODELAYER_CODEX_API_KEY_HEADER` | Codex | Header that carries the API key instead of `Authorization: Bearer`, for example `api-key` |
| `CODELAYER_CODEX_MODEL` | Codex | Model name sent to the endpoint. The model selected in openlayer still sets prompts, effort, and cost data |
| `CODELAYER_CODEX_REASONING_SUMMARY` | Codex | `auto`, `concise`, or `detailed`. Unset sends no reasoning summary. Any other value stops the session before the first request |
