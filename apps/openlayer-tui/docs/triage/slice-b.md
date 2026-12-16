# Gate 1: slice B triage

Slice B is "review an artifact". The user opens a markdown or HTML artifact, sees it rendered with kitty graphics, adds an anchored comment, sends the feedback to the session, and sees it confirmed, with web parity. It also carries the rows the owner moved out of slice A at its gate 3. This file triages what slice B takes from the prototype branch `tui-artifact-viewer`, read at `b72b2c8` from `main` at `584c367`. It uses the method of [core-modules.md](core-modules.md) and does not repeat that file's findings on `document/`, `feedback.rs`, `render/` and `graphics/`.

Paths with `B:` are on `tui-artifact-viewer`; others are on `main`. `P` is `packages/openlayer-client-rs/src`, `T` is `apps/openlayer-tui/src`. Churn counts come from `git log --oneline main..tui-artifact-viewer -- <path>`.

## Scope

`bun apps/openlayer-tui/scripts/surface-inventory/inventory.ts --gate B` lists 38 planned rows. At this gate the owner moved `host-status-stale` to deferred: the web reads it only in the launcher and the daemons settings list, and the TUI has neither. Artifact version switching (prototype ADR-02) was already deferred (`artifacts.versions.list`, `artifacts.versions.get`).

## What `main` already holds

| Item | Evidence | Consequence |
|---|---|---|
| `packages/openlayer-render-rs` equals the prototype's `render/` | The last branch render commit, `8295c5d`, predates the move commit `82b08f2`. The diff is clippy attributes, `RenderPoolError` for `crate::Error::Render`, and style. The render references have identical blob ids. | The core-modules.md render findings hold on `main`: string failures (`lib.rs:136,143`), failures cached for the session (`lib.rs:198`), terminal rows in the request (`lib.rs:87,93-94`). |
| The Rust half of the Mermaid `nodeBorder` fix | `src/renderers.rs:411` uses the accent; `scripts/render-references.mjs:52` too. | The web still ships `nodeBorder: '1px'` (`packages/ui/src/components/mermaid-diagram.tsx:70`), so render fidelity is checked against a look the web does not ship. The branch's web change plus a `Subgraphs` story closes that. |
| `document/` and `feedback.rs` | `git diff tui-artifact-viewer main` on both finds only clippy attributes and `if let` rewrites. | Carry over, as core-modules.md decided. Its open fixes remain: 14 `open.unwrap()` in `markdown.rs`, `Block.block_type: String`, `AnchorV2::validate -> &'static str`. |
| Artifact and comment rows | `P/domain.rs:96-160`, `P/sync/rows.rs:169,194`. | `ArtifactId` and `CommentId` are `String` aliases (`domain.rs:87-88`); ADR 0009 makes write-target ids UUID newtypes. |
| Terminal support for graphics | capabilities and `tmux_passthrough` (`T/terminal/mod.rs`), `on_restore_write` (`guard.rs`), `KittyReply` (`replies.rs`). | The graphics transport links against `main`'s terminal module with two re-exports. |
| Scoped proxy routes | `apps/openlayer-electric-proxy/src/routes/v2.ts:106-131`; unscoped `/artifact-comments` at `v2.ts:48`. | Only the per-task comments route is missing. |

## Rows by journey

"Home" names where the row lands under ADR 0009 and 0012: core is `openlayer-client`, app is `openlayer-tui-app`, bin is `openlayer-tui`.

**Open, render, graphics**

| Row | Prototype | Home |
|---|---|---|
| shape `/v2/tasks/:taskId/artifacts` | `B:P/sync/mod.rs:37,58,182` | core: a `Route` variant wanted by a new `Focus` variant |
| `uploads.downloadUrl` | `B:P/api.rs:204-230`, `B:T/event_loop.rs:498-503` | core: a `Cmd` the driver runs, bytes back as an `Input` |
| render and kitty (the journey, no row) | `B:T/graphics/mod.rs`, raster and band state in `B:T/app/mod.rs:280-302,2303-2470` | bin: graphics and the render pool at the loop's edge; app: raster state as data |

**Anchors and comments**

| Row | Prototype | Home |
|---|---|---|
| shape `/v2/tasks/:taskId/artifact-comments` | `B:P/sync/mod.rs:38,59,187`, falling back to the unscoped shape on a 404 (`:324-333`, marked) | core `Route`; server route below |
| shape `/v2/artifact-comments` | the fallback only | open question 1 |
| `comments.create`, `comments.resolveBatch` | `B:P/api.rs:232-273,289-304` | core `WriteKind`s in the ledger |
| anchor-create-range, anchor-create-block | `B:T/app/mod.rs:188-195`; whole blocks only (`:50`, marked) | app selection; core `Document::anchor`, `anchor_block` |
| anchor-parse | `B:P/sync/rows.rs:161` | core rows |
| anchor-resolve, anchor-approximate | `B:T/app/mod.rs:2097-2102,220-235` | core `Document::resolve` |
| thread-resolution-by-root | `B:T/app/mod.rs:833` | core |
| comment-projection | `B:T/app/mod.rs:2092-2167,2490-2500` | core view, not the shell |
| comment-thread-order | the pane sorts by `(first_block, created)` (`B:T/app/mod.rs:2166`) and ignores in-block offset; `feedback.rs` follows `compareThreads` | core: one order for the pane and the export |
| comment-visibility-filter | not built; open threads only | core view, app key |
| comment-format-partition | `B:P/feedback.rs:134-150` | core (carried) |
| comment-v2-optimistic, comment-v2-persistence | `B:T/app/mod.rs:2215-2244,2104-2112`, `B:T/event_loop.rs:621-650` (`await_txid`) | core ledger and store overlay |
| comment-task-scope | not built; `NewComment` has no task (`B:P/api.rs:25-31`) | core |
| task-permissions, comment-bulk-access | not built; `commentable` reads the file type only (`B:T/app/mod.rs:1910`) | core rules with a parity golden |

**Feedback and delivery**

| Row | Prototype | Home |
|---|---|---|
| feedback-export, feedback-llm-format | `B:P/feedback.rs:41`, called with `ExportMode::Send` only (`B:T/app/mod.rs:2281-2287`) | core |
| session-delivery-dispatch | `B:P/api.rs:306-318`, fresh ids per call (`:327,335`) | core: the existing send write (`P/writes.rs:173`) on a `SessionTarget` |
| bulk-delivery | not built; `ExportMode::SendAndResolve` has no caller | core |
| artifact-delivery-capability, send-capable | not built; the prototype checks only that a session exists (`B:T/app/mod.rs:2258-2261`) | core rule |

**Rows moved from slice A**

| Row | Prototype | Home |
|---|---|---|
| `organization.members.list`, task-scope-match (everything) | `B:P/api.rs:666`, picker `B:T/app/home.rs:280,334,401` | core `Cmd`; `board::matches_scope` exists; app: a new layer |
| `sessions.update`, session-mutations-optimistic | hand-rolled POSTs `B:P/api.rs:369,573,585,619` | core `WriteKind`s confirmed on `TaskSessions` |
| `sessions.queuedMessages.update` | `B:P/api.rs:404`, `B:T/app/session_pane.rs:626,1539` | core `WriteKind` beside queued removal |
| `/v3/agent-slash-commands`, `agentCommands.discoverWorkspace`, slash-command-merge, slash-command-match | `B:P/sync/mod.rs:217`, `B:P/api.rs:708` (hardcodes the agent), menu `B:T/app/session_pane.rs:223,295` | core `Route` plus the carried `commands/`; app: composer state |
| `hosts.alias.list` | not built | core |
| interrupt-confirm-lists-subagents | not built; `main` counts subagents (`T/view/copy.rs:246`) | core view and the interrupt overlay |

## Prototype modules not on `main`

| Module | LOC prod/total | Churn/fix | Verdict | Evidence | Goldens to keep | Component | Imported |
|---|---|---|---|---|---|---|---|
| `T/graphics/mod.rs` | 604/904 | 4/1 | revisit | core-modules.md: an unbounded thread per image (`:267`), whole images never forgotten (`:97`), a release-candidate rendering detail (`:570-575`), an encode failure with no reason (`:564`) | its 11 byte-stream tests | render service plus graphics transport | yes, unwired |
| `T/app/mod.rs` viewer state and update | 2505, tests 1533 | 26/11 | reference only | conflicts with ADR 0012 (below); defects below | the 55 `app/tests.rs` scenarios as specs to port, not byte goldens | document and anchor model, app loop | no |
| `T/view/layout.rs` | 665/810 | 5/3 | revisit | `DocumentLayout` holds ratatui `Line`s (`:10-11,26-30`) and `update` scrolls by them, but the app crate cannot depend on ratatui | 8 unit tests; the 16 B2 snapshots as the approved look (ADR-25), re-derived | review only | no |
| `T/view/mod.rs` artifact drawing, `view/help.rs` | 975, 254 | 18/4 | reference only | reads `AppState` and `Mode`; UTC-only times (`:257`) | the snapshots above | review only | no |
| `T/keymap.rs` artifact tries | 762/1238 | 21/4 | reference only | one shared `Action` chosen by `Mode x Place` (`:505-520`), the fall-through class ADR 0012 removes | 21 tests as the binding spec for per-layer tables | review only | no |
| `T/event_loop.rs` artifact effects | 1073/1089 | 24/6 | drop | `await_txid` per write (`:604,609,647`) contradicts ADR 0010 | none | none | no |
| `B:P/api.rs` comment, upload and delivery calls | in 834 | 13/1 | revisit, port to `main`'s `api.rs` | a fake 400 for client validation (`:233-237`); fresh ids per call | payload tests at `B:P/api.rs:835-1510` | review only | no |
| `B:P/sync` artifact, comment and slash routes | | | drop | replaced by ADR 0010's `Route`; the 404 fallback (`:324-333`) | `main` has the row decode tests | none | no |
| `e2e/journey.ts` review steps | 644 | | reference only | | steps at `:140-280` outline the gate 3 journey | none | no |

**Defects in the prototype, found by reading.** Not run.

- Feedback carries other artifacts' threads. `send_feedback` passes the task-wide comment rows (`B:T/app/mod.rs:2281-2284`), and `feedback::open_threads` (`B:P/feedback.rs:134`) never filters by artifact, although `export`'s doc says "every comment row of the artifact" (`:36`). The carried `feedback.rs` on `main` has the same signature, so the slice B caller must pass one artifact's rows, or `export` must filter.
- A send from the artifact list pushes a pending delivery and returns with no effect (`B:T/app/mod.rs:2280`), so later sends say it is already on its way.
- The feedback target is the task's latest session (`B:P/api.rs:190-200`, marked), not the session on screen.

**How the prototype shell conflicts with ADR 0012.** Its state is a flat `AppState` (`B:T/app/mod.rs:304-350`) with a second session identity for feedback (`:324`) and its own `pending_writes` ledger (`:241-267`). Its `Mode` stores 22 variants (`:47-131`) that mix focus, overlays and drafts. Its update is already `Event -> Vec<Effect>`, but raster and band bookkeeping (`ImageId`, `ForgetImage`, `RetainRenders`, `:412-448`) puts transport state in app state. Slice B rebuilds this on `main`'s `App`, derived layers and the client ledger, using the prototype's tests as the spec.

## Server and web changes on the branch

- **Per-task comments route.** Reference only. The branch rewrote the whole scoped-shape tuple and changed `taskSessionsVisibleTo`; neither belongs in slice B. Slice B needs one `taskArtifactCommentsVisibleTo` in `packages/db/src/authz.ts` (the rule `main` uses unscoped at `authz.ts:417`, plus `task_id`), one tuple in `v2.ts`, and the branch's access and path-parameter tests. ADR 0004 assigns it to slice B; it ships to production before the TUI depends on it.
- **Mermaid `nodeBorder` in `packages/ui`.** Carry over; see open question 3.
- **The mockup rule (prototype ADR-10).** One line in each of three daemon files, two rpi skills and `docs/reference/system-prompt-additions.md`. See open question 4.

## Import commit

The import brings in only the graphics transport, unwired, with its tests. Two changes from the prototype:

- It takes a local `Raster { width, height, rgba }`, the shape `openlayer_render::Raster` produces, instead of the render crate's type. Linking `openlayer-render` into the binary would fail `check-no-terminal-deps.sh`, which keeps the render stack out of the binary that must cold start in 150 ms. How the binary links and starts the render stack is a gate 2 decision.
- `deny.toml` lets `ratatui-image` depend on ratatui. Its cast lints carry a scoped `expect` with the reason, as the render crate does.

Nothing else is imported. The shell, views, keymap, event loop, API calls and sync routes are rebuilt on `main`'s design, and the prototype stays on its branch as the spec, cited by path.

## Open questions

Raised for the owner; gate 2 settles the design ones.

1. **Comments shape.** The per-task route (ADR 0004 plans it) or the unscoped shape on `main`. If the per-task route is chosen, the unscoped row becomes `excluded` under ADR 0008. Gate 2.
2. **Render in the binary.** Link it lazily, start the pool after the first frame, or a separate process, with cold start held at 150 ms and binary size at 60 MB. Gate 2, render service component.
3. **The Mermaid web fix.** It changes the web, so it ships ahead of the slice. Its own commit on `main`, or a branch. Owner.
4. **The mockup rule.** Re-land it on `main` in slice B, or leave it out. Owner.
5. **Send-and-resolve and copy.** The web sends and resolves by default and offers copy when no session can take the message (S9 D1, D2). The prototype has neither. Gate 2.
6. **Delivery target.** Which screen holds the viewer under ADR 0012, and whether a viewer opened from the task delivers. Gate 2.
7. **Comment ids.** The prototype sends no id (`B:P/api.rs:257`). A client-minted UUID would let ADR 0011's row-presence confirmation and safe retry cover comment writes. Gate 2.
8. **Pinned pre-releases.** ratatui-image `=13.0.0-rc.1` and the Blitz beta (prototype ADR-09). Not checked for newer releases. Gate 2.
9. **How the slice B budgets are measured** and which run in CI. Gate 2.
