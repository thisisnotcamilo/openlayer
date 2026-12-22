# openlayer-tui: planned work

What the TUI does not do yet, and the code already in the tree for it. That code has no production caller. Tests and the parity checks keep it compiling and in step with the web. When you build a feature, remove the `#[expect(dead_code)]` markers on its code, then change its rows in `scripts/surface-inventory/classification.json` from `deferred` to `covered`.

[docs/surface-inventory.md](docs/surface-inventory.md) is the full list of surfaces, with the reason for each status. `bun run check:tui-surface-inventory` keeps it current. This file groups its deferred rows by feature and says where the code is.

## Features with code ready

Paths are relative to `packages/openlayer-client-rs/src`.

| Feature | Code | Checked by | What is missing |
|---|---|---|---|
| Home's board | `board/mod.rs` | `check:tui-board-parity` | A view beside the list ([ADR 0007](docs/adr/0007-home-is-a-list.md)) |
| Auto-advance switches | `auto_advance.rs`, `TaskUserSettings` in `domain.rs` and `sync/rows.rs` | `check:tui-auto-advance-parity` | The `/v2/task-user-settings` shape, the `tasks.update` write, and a view |
| Model name, change, and context use of an open session | `models/mod.rs` | `check:tui-model-parity` | The composer bar and the model change write |
| Artifacts grouped as created, edited, and source | `artifact_groups` in `sessions/transcript.rs` | `check:tui-transcript-parity` | The grouped list in the artifact pane |
| Send an unresolved message again | `Client::resend` in `client.rs` | `client/tests.rs` | A key. It is the user's choice, never automatic ([ADR 0011](docs/adr/0011-session-follow-and-writes.md)) |

## Features with no code yet

| Feature | Inventory rows to start from |
|---|---|
| Review diffs | `/v2/diff-comments`, `/v2/streams/tasks/:taskId/diff-*`, `diffComments.*`, `diff-*` |
| Pull request status, checks, and merge | `integrations.github.pullRequests.*`, and the `pr-status` stream |
| Rename and archive | `tasks.update`, `tasks.archive`, `task-mutations-optimistic`, `archive-*`, `task-owner` |
| Edit, delete, and resolve single comments | `comments.edit`, `comments.delete`, `comments.resolve`, `comments.resolveAll`, `feedback-export-thread` |
| Artifact versions, deletion, and comment counts | `artifacts.versions.*`, `artifacts.updateDeletionStatus`, `artifact-open-comment-counts` |
| Hand off to another agent | `sessions.handoff`, `handoff-gate`, `handoff-target` |
| Next step and workflow phases | `session-next-step`, `next-step-*`, `task-has-next-step`, `workflow-phases` |
| Bypass and permission mode controls | `bypass-toggle`, `bypass-nudge`, `permission-mode-on-model-change` |
| Attach files, images, and text to a prompt | `uploads.create`, `uploads.upsertText`, `uploads.getPresignedUrl`, `uploads.v2.getPresignedUrl` |
| Shared tasks and sessions | `/v2/task-user-acls`, `/v2/task-organization-acls`, `sessions.multiplayerPrompting.update`, `transcript-sender-names`, `organization.members.listActive` |
| Unread state and the notification inbox | `mark-unread`, `mark-read`, `unread-task-ids`, `approval-notifications` |
| Keep unsent text across restarts | `composer-drafts` |
| Page through folded history | `transcript-compaction-reveal` |
| Read through the API when a shape is unhealthy | The query-mode fallback rows |

## Out of scope of launch and fork

| Feature | Why it waits |
|---|---|
| Titles from `ai.generateTitle` | It calls a model through an API key. It must first be refactored to run on Claude Code. Until then a launch is titled by the prompt's first line (`task_title` in `sessions/launch.rs`) |
| Launch into a project (`tasks.v2.create`, `sessions.v2.create`) | The TUI refuses and names the web app ([ADR 0024](docs/adr/0024-writes-that-create-their-target.md)) |
| Launch a draft that has a ticket or a workspace | `tasks.launchDraft` would erase them. The TUI refuses and names the web app |
| Compare a launch and a fork with the web on a devstack | A journey script like `e2e/session-journey.ts` that does both in the TUI and in the web and compares the rows. It needs a devstack |

## Checks

`check:tui-vim-parity` passes, but neither CI nor `bun run check` runs it. CI would need Neovim installed.

## Known limits

Limits of what is already built are `shortcut:` comments beside the code. List them with `git grep 'shortcut:' apps/openlayer-tui packages/openlayer-client-rs packages/openlayer-render-rs`.
