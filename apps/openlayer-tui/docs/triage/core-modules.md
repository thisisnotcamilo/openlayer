# Gate 1: core module triage for openlayer-tui

Goal. Build the production openlayer-tui as a third client beside openlayer-ui and openlayer-native, using the `tui-artifact-viewer` prototype as evidence. Every module of `packages/openlayer-client-rs` must pass the production gate or be rebuilt behind its parity goldens. This file triages each module. It was produced read-only at `tui-artifact-viewer` (b72b2c8), 109 commits ahead of `main`.

Gate. (a) deep interface, (b) typed errors and no panics on external input, (c) no prototype shortcuts, (d) non-tautological tests, (e) no terminal dependencies in core.

Method. LOC counts production lines before each file's `#[cfg(test)]`, then the file total. Public items count `pub fn|struct|enum|trait|type|const|static|use` in production lines. Churn is `git log --oneline main..tui-artifact-viewer -- <path>`; "fix" counts subjects that start with `fix` or `revert`. "Web golden" means a `scripts/check-*-parity.sh` dumper runs openlayer-ui or packages/ui code to produce the golden. Paths below are relative to `packages/openlayer-client-rs/` unless they start with `apps/`.

## Table

| Module | LOC prod/total | Pub items | Verdict | Architect component | Gate failures | Churn (commits/fix) | Goldens and tests |
|---|---|---|---|---|---|---|---|
| lib.rs | 21/21 | 1 (+13 pub mod) | revisit | core public API and crate boundaries | a | 6/0 | none |
| error.rs | 32/32 | 2 | revisit | core public API | a, b | 2/0 | none of its own |
| domain.rs | 323/374 | 35 | revisit | core public API | a, b | 8/1 | 1 unit test |
| environment.rs | 153/266 | 7 | revisit | auth and environment | b, c | 2/0 | 4 unit tests, hand-written |
| api.rs | 834/1510 | 41 | revisit | core public API | a, b, c | 13/1 | 20 unit tests (fake HTTP), 2 devstack tests that skip silently |
| api/generated.rs + codegen | 10592 generated, 35 Rust, 154 TS | 789 generated | carry over | none | none blocking | 8/1 | contract drift check `check:contract-drift` |
| sync/mod.rs | 513/788 | 26 (sync total) | revisit | sync engine | b, c | 11/0 (sync total) | 5 tests on a scripted HTTP server; 1 devstack test that skips silently |
| sync/shape.rs | 267/420 | internal | carry over | sync engine (internal) | c (small) | in sync total | 7 unit tests; protocol from S1 |
| sync/rows.rs | 442/883 | internal | revisit | sync engine plus core public API | a, c | in sync total | 16 unit tests, hand-written rows |
| sessions/mod.rs | 486/488 (+524 tests.rs) | 63 (sessions total) | revisit | session follow | a, c | 9/1 | 6 tests on a scripted server |
| sessions/live.rs | 276/513 | 3 | revisit | session follow | b, c | 3/0 | 5 unit tests |
| sessions/transcript.rs | 616/823 | 12 | carry over | session follow (the pure fold) | c (small) | 6/1 | transcript_parity: 4 web goldens plus private corpus |
| sessions/home.rs | 103/103 | 9 | revisit | core public API | a | 2/0 | none |
| sessions/launch.rs | 379/592 | 16 | carry over | none | c (one marked shortcut) | 8/1 | launch web golden, 6 unit tests |
| sessions/fork.rs | 56/121 | 2 | carry over | none | c (small) | 1/0 | 2 hand-written tests, no golden |
| document/ | 1926/2229 | 24 | carry over | document/anchor model | b, c | 3/0 | anchor_parity: 47 class plus 7 stress block goldens, anchors golden, OD-97 corpus |
| feedback.rs | 224/224 | 3 | carry over | document/anchor model | none | 2/0 | byte-identical web golden, 2 modes |
| render/ | 1367/2283 | 27 | revisit | render service plus graphics transport | b, c, e (concepts) | 7/3 | 29 unit tests; render_fidelity SSIM against headless-Chrome references |
| board/ | 345/737 | 13 | carry over | none | c (small) | 2/0 | board web golden plus generated `rpi.json`, 7 tests |
| commands/ | 292/455 | 11 | carry over | none | c (small) | 1/0 | slash-command web golden plus generated `fallbacks.json`, 6 tests |
| models/ | 672/891 | 18 | carry over | none | b (one panic) | 1/0 | model web golden plus generated `bundled.json`, 5 tests |
| auto_advance.rs | 121/458 | 8 | carry over | none | b (minor) | 1/0 | auto-advance web golden, 6 tests |
| apps/openlayer-tui/src/terminal/ | 721 total | 10 | carry over | app loop (shell) | c | 4/2 | 8 tests (replies tokenizer, passthrough) |
| apps/openlayer-tui/src/graphics/ | 603/904 | 10 | revisit | render service plus graphics transport | b, c | 4/1 | 11 tests on the kitty byte stream |

Counts. Carry over: 12 (api/generated + codegen, sync/shape.rs, sessions/transcript.rs, sessions/launch.rs, sessions/fork.rs, document, feedback, board, commands, models, auto_advance, terminal). Revisit: 12 (lib.rs, error.rs, domain.rs, environment.rs, api.rs, sync/mod.rs, sync/rows.rs, sessions/mod.rs, sessions/live.rs, sessions/home.rs, render, graphics). Drop: 0 modules. Two dead items should go: `domain::TaskRef` (domain.rs:15, no caller) and `sync::ohash_string` (sync/mod.rs:506, only `tests/devstack_sync.rs` calls it).

`cargo test -p openlayer-client`, debug build. Lib unit tests 147 passed, 0 failed. anchor_parity 7 passed. transcript_parity 2 passed. api_devstack 2 and devstack_sync 1 "passed" in 0.00 s because they return early without `OPENLAYER_TUI_DEVSTACK*` set, so they report a pass that tested nothing. render_fidelity 5 passed in 553 s (debug build). Details are at the end.

Gate (e). `scripts/check-no-terminal-deps.sh` passes: no ratatui or crossterm in the core dependency tree. Terminal concepts still leak into `render` (see render).

## Worst three gate failures

1. One undecodable row stops a shape for good. `T::decode` fails at sync/mod.rs:465, `apply` returns `SyncStatus::Failed`, sync/mod.rs:430 turns it into `Interruption::Stop`, and sync/mod.rs:339 returns from the follower. No retry and no skip follow. A server that adds a row this client cannot read (for example a NULL in a column `rows.rs` treats as required) freezes Home or a followed session until restart. Only `SyncStatus::Failed(String)` shows it.
2. A panic reachable from synced data. models/mod.rs:563 indexes `windows.codex["gpt-6-astra"]`. A Codex session whose model is not in the table falls back to that key. If the web drops `gpt-6-astra` and `check-model-parity.sh --write` regenerates `bundled.json`, every such session panics the client. Same class, lower risk: `.expect` on compiled-in JSON at board/mod.rs:30, commands/mod.rs:82, models/mod.rs:145.
3. A retried send can post twice. api.rs:319 claims "client message and event ids, so a retry cannot queue twice", but api.rs:327 and api.rs:335 mint a fresh `Uuid::now_v7()` on every call. A caller that retries `SessionFollow::send` after `TxIdTimeout` (sessions/mod.rs:381) sends a second message. This is the slice A send path.

Runners-up. sessions/live.rs swallows every failure with no status (live.rs:177 `let _ = hydrate.await`, live.rs:182 and live.rs:185 return silently, live.rs:212 returns on any 4xx). `TxLog.seen` grows without bound for the life of a shape (sync/mod.rs:97, sync/mod.rs:486). api.rs builds 11 request bodies with `serde_json::json!` instead of the generated types (api.rs:475, 491, 516, 534, 576, 588, 607, 626, 656, 711), so a contract rename compiles and fails at run time. api.rs:632-648 hand-rolls the `sessions/update` POST.

## Slice A tracer bullet

Slice A is: Home lists tasks, follow a running session (shapes plus durable-stream text), send a message confirmed by txid, answer a tool approval. It touches these modules:

- environment.rs (origins, credential), error.rs, domain.rs (Task, Session, ConversationEvent, QueuedMessage, Approval, TxId).
- api.rs and api/generated.rs (`continue_session`, `resolve_approval`, `hydrate_session_stream`, error mapping), plus the codegen drift check.
- sync/mod.rs, sync/shape.rs, sync/rows.rs (tasks, sessions, events, queued messages, approvals shapes; `await_txid`).
- sessions/mod.rs (`follow`, `send`, `answer`), sessions/live.rs, sessions/transcript.rs.
- board/ for the Home list (`task_list`; `columns` only if the board view ships in slice A). Its status roll-up reads `domain::SessionStatus`.

Slice A does not touch document, feedback, render, graphics, models, commands, auto_advance, launch, fork, or home.rs writes. The shell's terminal/ module is needed by any shell.

Of the slice A modules, only sync/shape.rs, transcript.rs, board, and codegen carry over. The rest are revisit, so the tracer bullet runs through the architect run's new core API, sync engine, session follow, and auth design.

## Per-module evidence

### lib.rs (revisit)

21 lines. Exports 13 `pub mod` plus `Error` and `Result` (lib.rs:7-21). There is no facade: callers reach `sync::ShapeHandle`, `api::ApiClient`, `sessions::SessionsClient`, and pure helpers alike. The shell imports 12 core modules (`domain` 32 times, `sessions` 15, `api` 12). Crate boundaries are an architect component, so the export list is redesigned there. The doc comment states the no-terminal rule, which `check-no-terminal-deps.sh` enforces.

### error.rs (revisit)

32 lines, one flat `Error` with 10 variants. Gate (b) fails on stringly payloads. `Sync(String)`, `Transport(String)`, `Decode { detail: String }`, `Render { detail: String }`, and `Api { code: String }` (error.rs:14-28). A caller cannot branch on an API refusal without string compares; api.rs:729 already compares `code == "NOT_FOUND"`. The doc of `update_queued_message` (api.rs:403) and `send_queued_message_now` (api.rs:434) name codes callers must match as strings. `Display` strings embed the login command, which mixes presentation into core. Gate (a). Render failures do not use it (`RenderOutcome::Failed(String)`), and sync status uses `SyncStatus::Failed(String)`, so there are three error channels. Redesign with the core API: per-operation typed errors with an enum of the contract's error codes.

### domain.rs (revisit)

323 production lines, 35 public items, 8 commits (1 fix: 2e8e8e3). Gate (b) and type discipline. Every id is a `String` alias (domain.rs:5-8, 77-81), so a `SessionId` passes where a `TaskId` is wanted and api.rs re-parses each one as a UUID at call time (`parse_id`, api.rs:820). Closed sets stay strings: `Task.workflow_type`, `Task.worktree_timing` (domain.rs:204-205), `Session.coding_agent`, `Session.provider`. `TaskRef` (domain.rs:15) has no caller. The rows are hand-mirrored from `packages/db`, with nothing generated or checked against the schema. Useful content to keep: `Session::display_title`, `Approval::input_summary`, `SessionLabel::decode_list`. Redesign with the core API: newtype UUID ids, enums for closed sets, row types checked against the DB schema.

### environment.rs (revisit)

153 production lines, 7 public items, 2 commits, 0 fixes. Auth and environment is an architect component. Prototype choices to revisit: it reuses the CLI's saved login with no refresh (ADR-04, environment.rs:3); only `prod` and `local` exist (environment.rs:42-66); local origins are hardcoded `localhost:8700` and `localhost:8888` (environment.rs:25-26), which is acceptable as a default but belongs in the environment design. Gate (b). `Credential::load` turns an unreadable or corrupt session file into `NoSession` (environment.rs:108-111), so a permissions error reads as "not logged in". Public fields on `Environment` let callers build invalid ones. Tests are behavior tests with injected variables (environment.rs:154-266) and carry into the rebuild. `task_slug_from_directory` (environment.rs:136) is shell policy, not environment.

### api.rs (revisit)

834 production lines, 41 public items, 13 commits (1 fix: 0de2835). The `ApiClient` facade has 26 async methods, one per procedure. That is a shallow module: the interface is as large as the contract subset. Gate (a). api.rs imports `sessions::launch::{Workflow, auto_advance_flags}` (api.rs:21) while sessions imports api, a module cycle.

Gate (b). Client-side validation errors are disguised as server errors: `invalid` (api.rs:798) and `create_comment` (api.rs:233) return `Error::Api { status: 400, code: "INPUT_VALIDATION_FAILED" }` for checks that never reached the server. `Error::Api.code` is a string.

Gate (c). Eleven bodies built with `serde_json::json!` (list in the worst-failures section). A hand-rolled POST for `sessions/update` (api.rs:632-648). Marked shortcuts: `resolve_task` pages all tasks to match a slug (api.rs:169), `latest_session` picks the max UUID instead of the routed session (api.rs:199). The idempotency claim is false (api.rs:319, 327, 335). `discover_workspace_commands` hardcodes `"agent": "claude"` (api.rs:711). `TASK_PAGE_SIZE` uses `.unwrap()` in a const (api.rs:134); that is compile-time and safe, but `latest_session` repeats it with `.expect` at api.rs:192.

Tests are good evidence. They assert the payload a fake server receives and the error mapping (api.rs:835-1510), which is behavior per the test-behavior principle. They keep in the rebuild. Spikes: S2 (API client), S8 (send paths), S11 (launch).

### api/generated.rs and codegen (carry over)

progenitor output from `codegen/openapi-3.0.json`, which `codegen/generate-openapi.ts` builds from the oRPC contract for a fixed list of 23 operations. `generate-client.sh --check` is the drift check (`check:contract-drift`). The 35-line `codegen/src/main.rs` reports errors on stderr and exits non-zero. Churn 8 commits (1 fix: 0de2835).

Fixes. None blocking. `#[allow(clippy::all, unused, mismatched_lifetime_syntaxes)]` on the generated module (api.rs:7) is justified for generated code; keep it with a one-line why. Decide in the API redesign whether the 11 `json!` bodies move onto the generated types; that is the payoff of carrying codegen over. Spike S2.

### sync/mod.rs (revisit)

513 production lines; the sync module has 26 public items, 11 commits, 0 fixes. The sync engine is an architect component. What works: one follower task per shape, publish only at `up-to-date` (sync/mod.rs:482), `await_txid` that also honors `snapshot-end` bounds so a write that landed before a refetch confirms (sync/mod.rs:91-104, 125-146).

Gate (b). One bad row stops the shape for good (worst failure 1). Any 4xx other than 401, 403, 404, 409 also stops it for good (sync/mod.rs:399-405).

Gate (c). The comments-route fallback is a marked shortcut (sync/mod.rs:324). `TxLog.seen` never shrinks (sync/mod.rs:97). Every publish clones all rows (sync/mod.rs:493).

Gate (a). `SyncClient` has 11 per-shape methods that each forward to `follow` (sync/mod.rs:182-236). That is a shallow surface; one generic `follow(ShapeSpec)` would hide the same. Reconnect has backoff (sync/mod.rs:342-346) but no test covers it.

Tests. Five behavior tests against a scripted HTTP server (sync/mod.rs:514-788). The server's replies are the author's model of Electric, not captured traffic, so they are not goldens. `tests/devstack_sync.rs` would check the real stack but skips silently. Spike S1.

### sync/shape.rs (carry over)

267 production lines, crate-internal. The Electric 1.x shape-log state machine, ported from S1 with named sources (`@electric-sql/client` 1.5.28, `@tanstack/electric-db-collection` 0.4.10). It is pure: messages in, `Batch` out. Seven unit tests feed message sequences and check the batch.

Fixes. Messages with no `headers` default to `Value::Null` (shape.rs:117) and an `update` for an unknown key is dropped (shape.rs:200-204); both are silent and should count into a diagnostic. `snapshot-end` with missing `xmin`/`xmax` reads as 0 (shape.rs:133-134), which makes `contains` false for everything; that is safe but should be a decode error. The marked linear scan (shape.rs:227) is fine for per-task shapes; the global `tasks` and `sessions` shapes for Home are the case to measure.

### sync/rows.rs (revisit)

442 production lines. Hand-written decoders from typed shape rows to domain types, one per row type. The value parser mirrors `@electric-sql/client`'s `defaultParser` and openlayer's jsonb override (rows.rs:1-6). It moves with the domain redesign.

Gate (c). Arrays stay text, marked (rows.rs:36). Signed-in author names are missing, marked (rows.rs:188). Unknown enum values are mapped on purpose, each with a comment (rows.rs:166, 212, 229, 326, 363, 384). `Host.supported_models` that fails to parse becomes `None` silently (rows.rs:414-415). Sixteen hand-written tests. The schema-to-decoder link is the risk worst failure 1 depends on. Spikes S3, S7.

### sessions/mod.rs (revisit)

486 production lines; sessions has 63 public items, 17 commits (3 fixes). Session follow is an architect component. `SessionFollow` is close to the right deep shape: one handle that hides four shapes, the fold, live text, and which shape confirms which write (sessions/mod.rs:1-5, 375-484).

Gate (a). `follow` takes the caller's artifacts snapshot and an optional task (sessions/mod.rs:69-74). With `task: None` the sessions shape starts only when an artifact names the task (sessions/mod.rs:229-244), so interrupt, permissions, model, and `InterruptAndSend` writes time out on a task with no artifacts. The shell always passes `Some(task)` (apps/openlayer-tui/src/event_loop.rs:689), so the fallback is dead code that the interface still advertises. `SessionsClient` mixes follow, Home writes (home.rs), and launch (launch.rs).

Gate (c). The fold loop wakes on 12 `select!` arms (sessions/mod.rs:281-296) and sleeps a fixed 16 ms after each fold (sessions/mod.rs:274); the frame pacing is an app-loop concern living in core. Gate (b). `send` has the retry double-post (worst failure 3).

Tests. Six tests through the public interface against a scripted server (sessions/tests.rs:304-524): republish on change, txid on the right shape per outcome, rejected send returns at once, follow stops when dropped, live text gated on sync. They assert observable behavior and carry into the rebuild. Spikes S8, S10.

### sessions/live.rs (revisit)

276 production lines. Durable-stream long-poll reader and the block state (`LiveTextState::apply`, live.rs:79-131).

Gate (b) and (c). Every failure is silent: hydration result ignored (live.rs:177), URL and client build failures return (live.rs:182, 185), any 4xx returns (live.rs:212), undecodable values are skipped (live.rs:229). No status reaches the caller, so "live text stopped" and "no text yet" look the same. It builds its own `reqwest::Client` per stream (live.rs:185). The block-state fold is pure and tested; keep it. Five unit tests. Spike S8.

### sessions/transcript.rs (carry over)

616 production lines, 12 public items, 6 commits (1 fix: f3a574d). `fold` and `artifact_groups` are pure functions from rows to the transcript (transcript.rs:129, 227). That is a deep module with a two-function interface.

Goldens. `tests/transcript_parity.rs` checks four committed fixtures against goldens that `apps/openlayer-tui/scripts/transcript-parity/dump-goldens.tsx` produces by mounting openlayer-ui's `useSessionEvents` and `classifyDbArtifacts`. Captured real sessions are checked when `OPENLAYER_TUI_TRANSCRIPT_CORPUS` is set. Spikes S8, S9.

Fixes. The five `Regex::new(..).expect("valid regex")` (transcript.rs:435, 521, 524, 563, 565) are literals; a unit test that forces each `LazyLock` makes them safe. `Transcript` carries shell timing fields (`followed_at`, `live_received_at`, transcript.rs:45-48); move them out with the session-follow redesign. `artifact_groups` has no shell caller today; keep it for slice B.

### sessions/home.rs (revisit)

103 lines, 9 public items, no tests. Home writes on `SessionsClient` that take the caller's `ShapeHandle` to confirm on (home.rs:25-92), plus `AutoAdvanceShape` to pick the confirming shape (home.rs:100). The caller must know which shape a write lands on, which is the knowledge `SessionFollow` hides for session writes. Redesign with the core API so writes confirm without the caller naming a shape.

### sessions/launch.rs (carry over)

379 production lines, 16 public items, 8 commits (1 fix: c98e687). Pure slug, first-session, and host checks with a web golden (`check-launch-parity.sh`), plus three async methods on `SessionsClient` (launch.rs:287-378).

Fixes. Rehome the three async methods onto the redesigned client. Replace `permissions_mode: Option<String>` with the domain enum (launch.rs:83, launch.rs:309, api.rs:78). The marked `task_title` shortcut (launch.rs:186) stays until the server titles launches. The default agent `"claude"` (launch.rs:282) matches the web; name it as a constant from the contract. Not in slice A or B. Spike S11.

### sessions/fork.rs (carry over)

56 production lines, 2 public items, 1 commit. Pure `fork_point` (fork.rs:26). Two hand-written tests; no golden.

Fixes. `FORKABLE_AGENTS` (fork.rs:10) copies `LAUNCHABLE_CODING_AGENT_VALUES`; generate it like `fallbacks.json` or add it to a parity dumper. Not in slice A or B. ADR-52, no spike.

### document/ (carry over)

1926 production lines across mod, anchor, markdown, markup, resolve; 24 public items; 3 commits, 0 fixes. The interface is three methods on `Document` (`parse`, `resolve`, `anchor`/`anchor_block`, document/mod.rs:66-145). That is deep: about 1,500 lines of marked and Tiptap emulation behind it.

Goldens. 47 class fixtures and 7 stress fixtures, the anchors golden, and the OD-97 private corpus, all dumped from the web's own code by `scripts/anchor-parity/dump-goldens.tsx` and checked by `tests/anchor_parity.rs`. Spike S3. The document/anchor model is an architect component, but the parser and resolver are clearly right against those goldens, so the architect run should take this interface as its baseline.

Fixes. Fourteen `self.open.as_ref()/as_mut().unwrap()` calls in the parser (markdown.rs:352, 357, 437, 487, 497, 512, 519, 567, 572, 653, 657, 667, 740, 751) depend on an internal invariant; have `open_block` and `ensure_inline_block` return `&mut OpenBlock`. `Block.block_type` is a `String` for a closed set (document/mod.rs:38). `AnchorV2::validate` returns `&'static str` (anchor.rs:79); give it a typed error. Marked shortcuts with known parity gaps: js-yaml vs serde_yaml (markdown.rs:35), HTML blocks kept as text only (markdown.rs:576), `==highlight==` across marks (markdown.rs:981), mid-paragraph `$$` (markdown.rs:1005), and a 36 ms resolve on the 1.9 MB seed (resolve.rs:296). Frontmatter that fails YAML parse is dropped silently (markdown.rs:46).

### feedback.rs (carry over)

224 lines, 3 public items, 2 commits. One function, `export` (feedback.rs:41). Byte-identical to two web goldens (`feedback-send.md`, `feedback-send-and-resolve.md`) plus root ids, dumped from the web exporter. A test pins the web's cross-thread name bug on purpose (tests/anchor_parity.rs:361). The one marked shortcut (feedback.rs:219) is exact for UUID ids. No fixes required. Spike S3.

### render/ (revisit)

1367 production lines, 27 public items, 7 commits with 3 fixes (8295c5d, 66847c8, 666f474), the highest fix ratio in core. Render service plus graphics transport is an architect component. The pool design is sound: two workers, per-worker page affinity, `catch_unwind` with fresh renderers after a panic (render/mod.rs:420-436), a byte-budget cache.

Gate (b). Failures are strings: `RenderOutcome::Failed(String)`, `MeasureOutcome::Failed(String)` (render/mod.rs:112-123), `Renderers::render -> Result<Raster, String>` (renderers.rs:158). Failures are cached for the whole session with no retry (render/mod.rs:177, marked). `.expect("just laid out")` (renderers.rs:155) and `.expect("a raster is unshared...")` (renderers.rs:193) are invariants. Gate (c). Four marked shortcuts (renderers.rs:291, 568, 774; cache.rs:85); the `<symbol>` regex rewrite of SVG (renderers.rs:774-781) runs on artifact input. Gate (e). No terminal crate, but the request and layout speak terminal rows: `row_height_css`, `BAND_ROWS = 64`, and a kitty 297-row limit in the doc (render/mod.rs:64-99). A non-terminal client would carry a terminal concept.

Tests. 29 unit tests and `tests/render_fidelity.rs`, which scores SSIM against references that `scripts/render-references.mjs` makes with headless Chrome (S5 method). Those references are the golden to keep. S5 measured merman p50/p95 at 13.5/19.3 ms and Blitz mockups at 45/68 ms against 100 ms and 300 ms budgets (docs/spikes/S5-render-fidelity.md:82-84).

### board/ (carry over)

345 production lines, 13 public items, 2 commits. Pure functions over task and session rows (`columns`, `task_list`, `drafts`, `aggregate_task_status`). `check-board-parity.sh` regenerates `rpi.json` and goldens from the web's `buildKanbanColumns` and friends.

Fixes. `.expect` on the compiled-in `rpi.json` (board/mod.rs:30): add a test that forces the `LazyLock`, or parse it in `build.rs`. `activity_minute` and `rpi_labels` have no shell caller; make them crate-private. Slice A uses `task_list` for Home. ADR-54, no spike.

### commands/ (carry over)

292 production lines, 11 public items, 1 commit. Pure slash-command matching with web goldens and generated `fallbacks.json`. The one fix is the `.expect` at commands/mod.rs:82, handled as for board. Not in slice A or B. ADR-48.

### models/ (carry over, with one required fix)

672 production lines, 18 public items, 1 commit. Model picker tables and context-window math with web goldens and generated `bundled.json`.

Required fix. The index at models/mod.rs:563 panics if the regenerated table lacks `gpt-6-astra` (worst failure 2). Return the web's fallback from the table itself, or make the dumper emit the fallback key and test it. Also the `.expect` at models/mod.rs:145. Not in slice A or B.

### auto_advance.rs (carry over)

121 production lines, 8 public items, 1 commit. Pure rules with a web golden. `workflow_type` and `worktree_timing` are strings (auto_advance.rs:46, 64). Switch to the domain enums when domain.rs changes. Not in slice A or B.

### apps/openlayer-tui/src/terminal/ (carry over)

721 lines (guard 102, mod 76, probe 197, replies 346), 4 commits with 2 fixes (9b89f0f paste, 666f474 sizing). Capability probe by query replies, a restore guard, and a reply tokenizer. Spike S4 for kitty replies and S6 for the guard design. Eight tests cover the tokenizer and tmux passthrough; guard.rs and probe.rs have none.

Fixes. Remove `#[allow(unused_imports)]` and its shortcut (terminal/mod.rs:14-17) once the new app loop calls them. The `let _ =` writes in the restore path (guard.rs:90-101) are correct best effort on exit; keep them with a one-line why. `decode_keys` handles a marked subset of keys (replies.rs:189); decide with the keymap whether that subset is enough. OSC 8 support is assumed from XTVERSION (probe.rs:119, marked).

### apps/openlayer-tui/src/graphics/ (revisit)

603 production lines, 4 commits (1 fix). Kitty Unicode-placeholder transport with chunked uploads between frames, tiling past 297 rows, and band eviction. Spike S4 proved the approach. It is half of the render-service-plus-graphics-transport component.

Gate (c). One thread per image, unbounded (graphics/mod.rs:267, marked). Whole images are never forgotten (graphics/mod.rs:97, marked). `take_transmission` renders a protocol off screen to pull the bytes that ratatui-image `=13.0.0-rc.1` prefixes to the first cell (graphics/mod.rs:570-575). That depends on a release candidate's internal rendering detail. Gate (b). An encode failure returns `None` with no reason (graphics/mod.rs:564). Eleven tests assert the escape byte stream and placeholder diacritics, which is what the terminal observes; keep them as the transport's goldens.

## Timing data

`apps/openlayer-tui/src/timing.rs` writes JSON lines to the path in `OPENLAYER_TUI_TIMING_LOG`; `e2e/timing-summary.ts` reads them. The only log in that format on this machine is `/tmp/tui-timing-trace2.jsonl` (2026-12-15 12:54). It holds 3 `session_ready` values (1498 ms, 183 ms, 770 ms) and 10 `key_to_frame` values between 0.35 ms and 1.36 ms. Conditions (stack, session size, build profile) are unknown, so treat it as anecdotal. The 1498 ms and 770 ms values exceed the 500 ms readable budget of ADR-44 criterion 1, but nothing says which session or stack they ran against. `/tmp/tui-timing-zx*.jsonl` hold debug lines with Rust `Debug` output (`None`, `Instant { .. }`), not timing rows, and `timing-summary.ts` fails to parse them. No `timed-run.ts` output was found.

## cargo test results

Run once, debug build, from the repo root on `tui-artifact-viewer`. Wall time 9 min 20 s, nearly all in render_fidelity, whose header says to run it with `--release`. Every suite passed. 164 tests passed, 0 failed, 0 ignored.

- Lib unit tests: 147 passed in 5.5 s.
- anchor_parity: 7 passed. It includes the OD-97 corpus tests, because `~/.openlayer/tui-corpus/od-97` exists on this machine.
- transcript_parity: 2 passed.
- render_fidelity: 5 passed in 553 s.
- api_devstack (2) and devstack_sync (1) "passed" in 0.00 s with no devstack variables set. They return early, so they tested nothing. A production gate should mark them `#[ignore]` with a reason, so a skip reads as a skip.
- Doc tests: 0.
