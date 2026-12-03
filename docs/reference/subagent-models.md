# Subagent models and effort

The model and effort of each subagent that openlayer registers for a session. Claude Code subagents are in `apps/openlayer-daemon/src/agents/claudecode/bundled-agents.ts`, and the session effort is in `apps/openlayer-daemon/src/effects/services/claude-sessions/query-options.ts`. Codex subagents are in the `@humanlayer/codelayer` package and `apps/openlayer-daemon/src/agents/codelayer/research-model-routing.ts`. Subagents that a project or user defines set their own model and effort.

## Claude Code subagents

`sonnet`, `haiku`, and `inherit` are Claude Code model aliases. `inherit` is the session's model.

| Subagent | Model | With **Faster research subagents** on |
|---|---|---|
| `rpi:codebase-analyzer` | `sonnet` | `haiku` |
| `rpi:codebase-locator` | `sonnet` | `haiku` |
| `rpi:codebase-pattern-finder` | `sonnet` | `haiku` |
| `rpi:implementation-reviewer` | `sonnet` | `sonnet` |
| `rpi:implementer-agent` | `sonnet` | `sonnet` |
| `rpi:outline-implementer-agent` | `inherit` | `inherit` |
| `rpi:web-search-researcher` | `sonnet` | `sonnet` |

## Claude Code effort

| Setting | Value |
|---|---|
| Session effort | The effort selected for the session, sent to Claude Code as `effort` and as `CLAUDE_CODE_EFFORT_LEVEL` |
| No effort selected | `CLAUDE_CODE_EFFORT_LEVEL` is `high` |
| `CLAUDE_CODE_EFFORT_LEVEL` in the daemon's environment | Replaces the value above |
| Effort per subagent | Not set. No subagent definition has an effort field |

## Faster research subagents

| Property | Value |
|---|---|
| Location | **Settings**, **Experiments**, **Faster research subagents** |
| Takes effect when | The user's setting and the instance setting are both on. The instance setting is on by default |
| Changes | `rpi:codebase-analyzer`, `rpi:codebase-locator`, and `rpi:codebase-pattern-finder`, from `sonnet` to `haiku` |
| Does not change | The session model, the other Claude Code subagents, Codex subagents |

## Codex subagents

Codex subagent names carry no prefix.

| Subagent | Model | Effort |
|---|---|---|
| `general-purpose` | Session model | `low` |
| `bash` | Session model | `low` |
| `codebase-analyzer` | `gpt-5.6-terra` when research routing applies, else session model | `xhigh` with `gpt-5.6-terra`, else `low` |
| `codebase-locator` | Same as `codebase-analyzer` | Same as `codebase-analyzer` |
| `codebase-pattern-finder` | Same as `codebase-analyzer` | Same as `codebase-analyzer` |
| `web-search-researcher` | Same as `codebase-analyzer` | Same as `codebase-analyzer` |
| `implementer-agent` | Session model | `low` |
| `outline-implementer-agent` | Session model | Session effort |

Codex has no `implementation-reviewer`. Codex fast mode is a session setting and also reaches the research subagents.

## Codex research routing

Research routing sends the four research subagents to `gpt-5.6-terra` at `xhigh`.

| Condition | Value |
|---|---|
| Session model | One of `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna` |
| Host model list | Offers `gpt-5.6-terra`, or the host has reported no list |

## Examples

| Session | Research subagent | `rpi:implementer-agent` or `implementer-agent` | `rpi:outline-implementer-agent` or `outline-implementer-agent` |
|---|---|---|---|
| Claude Code, Opus | Sonnet, or Haiku | Sonnet | Opus |
| Claude Code, Fable | Sonnet, or Haiku | Sonnet | Fable |
| Claude Code, Haiku | Sonnet, or Haiku | Sonnet | Haiku |
| Codex, `gpt-6-sol` at `high` | `gpt-5.6-terra` at `xhigh` | `gpt-6-sol` at `low` | `gpt-6-sol` at `high` |
| Codex, another model at `high` | Session model at `low` | Session model at `low` | Session model at `high` |

## Library researcher

| Property | Value |
|---|---|
| Runs on | The openlayer API server, not the host |
| Model | Sonnet, with the instance's `ANTHROPIC_API_KEY`. Off without the key |
| Switch | **Settings**, **Experiments**, **openlayer library researcher**. The user's setting and the instance setting must both be on |
| Affected by **Faster research subagents** | No |
