# 0024. Launch and fork: writes that create their target

- **Status:** accepted.
- **Revises:** [0011](0011-session-follow-and-writes.md), where every write names a session that exists.
- **Builds on:** [0002](0002-production-use.md), [0012](0012-app-loop-and-keys.md).

## Context

A launch and a fork create the session they are about. A probe ran each procedure against the test Postgres and sent the same ids again:

| Write | Same ids again | Host offline |
|---|---|---|
| `tasks.launchDraft` | `already-launched`, with the first outcome (existing tests) | Accepted, and the session waits (existing test) |
| `sessions.launch` | 500, one session and one event exist | 403, nothing written |
| `sessions.v2.fork` | 500, one fork exists | 403, nothing written |

Two identical `sessions.launch` calls at the same time also leave one session: one succeeds and the other gets the 500.

## Decision

**The client mints the ids, so the target exists at once.** A launch and a fork are two more session write kinds, whose `SessionTarget` is the session they create. The new session's screen opens as soon as the user submits, with the text as a pending row.

**Confirmed by the session row**, in `TaskSessions(task)` or in Home's `Sessions`, or by the txid. The task row is not evidence, because a saved draft has one before it is launched.

**Reposted with the same ids.** The primary keys make a duplicate impossible. If the first attempt committed, the repeat gets a 500 and the row confirms the write.

**A refusal is final only if no earlier attempt has an unknown outcome.** A first attempt can commit, and its repeat can get a 403 because the host went offline in between. Reading that as "nothing was written" would give the text back and invite a second launch. The write becomes `Unresolved` instead, and `S` posts it again with the same ids.

**The text is never lost.** A final refusal goes back to the launch screen or to the source session, with the text, the choices, and what was typed since. A launch left with `q` is kept for the run.

**The screen shows what is sent.** `resolve_launch` settles the defaults and the choices for both the launch screen and the request. A parity golden compares the whole `tasks.launchDraft` input with the web's.

**An offline host blocks a new session and a fork**, as the server does, and not a new task.

**A draft already launched elsewhere** opens the session the server names, with the prompt unsent in its composer.

## Checked on a devstack

`e2e/launch-journey.ts` launches a task, forks it, and adds a session, first in the TUI and then in the web, and compares the rows both leave. The fork is asked which codewords it was told, so its answer shows that it kept what came before the fork point and nothing after it.

## Different from the web

- **Defaults.** The server stores only the default agent and model. The TUI starts at this machine and the directory it runs in, and takes the model's default effort. A freeform task and a new session start in the mode that asks before each tool.
- **A bare 403.** `tasks.launchDraft` refuses a host that is not the user's with a `FORBIDDEN` that has no data, which means a refused credential on every other call. For this call it is a refusal, and only a 401 asks to sign in.
- **A title with no letter or digit the slug keeps**, such as one in Japanese, gets the slug `task-` and a suffix. The web asks for another title.

- **Effort.** `sessions.launch` checks the effort against the server's own table, and the hosts offer levels for models that table does not list, such as Haiku 5.5. The TUI sends none for those. The web sends one, and the server refuses its session.

## Left to the web

- Tasks backed by a project, which launch through `tasks.v2.create` and `sessions.v2.create`.
- Drafts with a ticket, a workspace, or the one-shot workflow. `tasks.launchDraft` overwrites those columns, so launching such a draft without them would erase them.
