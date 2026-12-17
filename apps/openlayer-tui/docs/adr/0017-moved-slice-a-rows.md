# 0017. Where the rows moved from slice A land

- **Status:** proposed (slice B gate 2). These rows get a review, not an architect run ([0003](0003-slices-branches-and-gates.md)).
- **Builds on:** [0010](0010-sync-engine.md), [0011](0011-session-follow-and-writes.md), [0012](0012-app-loop-and-keys.md).

## Decision

- **Owner names and the owner filter** (`organization.members.list`, the everything half of `task-scope-match`). A one-shot command per credential epoch, like `FetchMe`. Members land in the home tables. A new `OwnerPicker` layer, opened by `:owners`, fills `TaskScope.selected_user_ids`, which `board::matches_scope` already reads. `o` stays the mine and everyone toggle. The same members give the feedback export its author names.
- **Session updates** (`sessions.update`, `session-mutations-optimistic`). `WriteKind::UpdateSession { patch }` beside `Interrupt`, confirmed when the `TaskSessions` row shows the patched fields or by txid. A set is idempotent, so it is reposted. The view overlays an open patch on the session row at the read boundary.
- **The slash-command list** (`/v3/agent-slash-commands`, `agentCommands.discoverWorkspace`, `slash-command-merge`, `slash-command-match`). `Route::AgentSlashCommands` and a one-shot discovery per workspace per run, with the agent taken from the session row. The carried `commands::available` and `matching` feed a menu inside the `Composer` layer's state, not a new layer, because `Tab` and `Enter` keep their composer meanings.
- **Editing a queued message** (`sessions.queuedMessages.update`). `WriteKind::EditQueued { queued, text }` beside `RemoveQueued`, confirmed when the queued row's text equals the edit or by txid. Not reposted, because a delivered row refuses it.
- **Host nicknames** (`hosts.alias.list`). A one-shot command per epoch. A host's label is its alias, else its name, else the first six characters of its id.
- **Naming subagents in the interrupt question** (`interrupt-confirm-lists-subagents`). `SessionView::running_subagents` returns each running call's description, and the interrupt overlay lists them.

## Why

Each row reuses a pattern slice A already proved: a one-shot command like `FetchMe`, a write kind in the one ledger with a row-presence predicate, or carried rules behind a view. None needs a new spine mechanism.
