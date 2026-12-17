# 0016. One review per artifact in the core, and review writes in the one ledger

- **Status:** proposed (slice B gate 2).
- **Revises:** [0010](0010-sync-engine.md), where a want may now finish, and [0011](0011-session-follow-and-writes.md), whose ledger entries become tagged by journey and gain a follow-up.
- **Carries over:** `document/` (parse, resolve, anchor) and `feedback.rs` (export), with their goldens.
- **Arena:** see [0015](0015-render-worker-and-pixel-demand.md). The base is candidate 1, with grafts from candidate 3 (the follow-up slot, the delivery result, the guards, stale selections, threads only on markdown) and candidate 2 (UUID ids, the delivery route type, the block-anchored viewport).

## Decision

**The artifacts journey.** A new core module owns two routes, `TaskArtifacts(TaskId)` and `TaskArtifactComments(TaskId)` (the per-task route, [0019](0019-review-journey-product-rules.md)). The artifacts shape loads on every task and session screen after the screen's own shapes, which serves the list's count and tool-card links. Comments load while an artifact pane shows. The task's comment rows are private to the journey.

**Bodies are a want that finishes.** `Want::Body(BodyKey { artifact, content_hash })` loads one body. Inline text is parsed on a blocking task in the driver. S3-stored bytes go through `uploads.downloadUrl` and a GET with no credentials, are checked against `content_hash`, and are capped in size. So a 1.9 MB markdown never parses on the loop thread. A body lives while the screen wants it. A new hash is a new key, so an agent's update loads the new version and drops the old one. Failures are a typed `FetchFault`, drawn, and retried with backoff. This is the one change to [0010](0010-sync-engine.md): a want may complete instead of following forever. Followers, the store's single writer, and the failure table are unchanged.

**One review, one order.** `Review { artifact, content_hash, content }` for the artifact on screen is rebuilt in `apply` when its inputs change. Only markdown content carries threads, so commenting on a mockup or an image cannot be built, which matches the web's generic viewer. `feedback::project(artifact, document, rows) -> Projection` takes the artifact id and ignores rows of any other artifact. The comments pane, the gutter, `]c` and `[c`, the visibility filter (which never reorders), the open count, and `Projection::export` all read that one list. The carried `export` stays until its golden calls `project(..).export(..)`, then goes in the same change. Placements are memoized per content hash and root, so a new comment resolves one anchor.

**Anchors are built in the core.** The pane selects whole blocks. One block is `Document::anchor_block`, several are `Document::anchor` across them, and the core builds both. A selection carries the content hash it was made on. If the artifact changed meanwhile, the comment is refused as `Stale` with its text kept, and the user submits again. `AnchorV2::validate` returns a typed error. Character ranges are a later `Document::point_at` with its own golden.

**Ids.** `ArtifactId` and `CommentId` become UUID newtypes, parsed at the row boundary ([0009](0009-crates-and-core-api.md)).

**Review writes join the ledger.** An entry holds `Write::{Session { target, kind }, Artifact { target: ArtifactTarget, kind }}`, so a comment cannot carry a session and an interrupt cannot carry an artifact. `ArtifactTarget` is derived from the artifact row, so a comment's task cannot disagree with its artifact.

| Write | Id | Confirmed when | Retry |
|---|---|---|---|
| comment | a UUIDv7 minted once, sent as the comment id | a row with that id on `TaskArtifactComments`, or its txid | reposted like a send; the server returns the earlier result for a known id |
| resolve threads | none | every named root reads resolved or has left the shape, or its txid | idempotent, reposted |

A pending comment lives only in the ledger. The projection merges it at build time, and synced rows win by id.

**Feedback is the unchanged send.** `Client::deliver_feedback(route, artifact, mode) -> Result<Delivered, DeliverRefused>` exports from the core's own review, so the caller cannot choose the comments. `FeedbackRoute::{Session(SessionTarget), Task}` comes from the screen, so a task-level pane can only copy and the delivery target is the screen's one session identity. The rules of S9 D1 and D2:

- No open threads: refused.
- `CommentsSaving` while a comment of this artifact is posting, because `resolveBatch` refuses a batch that names a missing root.
- `AlreadySending` while a delivery of this artifact to this session is posting. An unresolved delivery never blocks the next one.
- No session, another task, no prompt access, or a status that takes no message: `Ok(Delivered::Copy(text))`.
- Otherwise `WriteKind::send` with a fresh id, as any message: send when idle, queue when running or waiting.

Send-and-resolve opens that send with `Entry::then: Option<FollowUp>`, the resolve of exactly the exported roots. The ledger takes it once, in the step that moves the send to accepted or confirmed, and drops it on refusal. No pending delivery slot exists anywhere. Feedback never denies a pending approval. The quit guard counts both writes with no new code.

**Permissions.** `artifacts::access` ports the owner half of `task-permissions` and `comment-bulk-access`. Grants on shared tasks stay deferred ([0019](0019-review-journey-product-rules.md)), and the server's typed 403 shows its reason.

**The app side.** `SessionScreen` and `TaskScreen` each gain an `ArtifactPane` with its back stack, cursor, selection, and drafts. `SessionScreen.target` stays the only session identity. The pane's layout is a terminal-free `DocLayout` in the app crate: row starts per block, byte ranges into the source, and embed rows. The update scrolls by it, and its viewport is anchored to a block so an embed that grows above does not move the reader. The text wrap moves into the app crate so the transcript and the pane use one wrap. Five layers join ADR 0012's set, each with its own action enum and table: `ArtifactList`, `Document`, `Selecting`, `CommentEditor`, `Threads`. The comments pane toggles with `t`, because a capital that neither moves nor talks to the agent breaks key rule 3. `Focus::Task` and `Focus::Session` gain the pane's focus. `Session` becomes a struct variant, built through `Focus::session(target)`.

## Why

Each piece of state has one owner. The ledger owns pending writes, the core owns the review, the app owns positions, and the binary owns pixels ([0015](0015-render-worker-and-pixel-demand.md)). The prototype's feedback exported every comment of the task (its `send_feedback` passed task rows to an exporter that never filtered), delivered to the task's newest session, and left a pending delivery that blocked later sends. Here the first cannot compile, the second has no second session identity to pick, and the third has no slot to hold.

## Rejected

- **A `Screen::Artifact` with a delivery session.** A second session identity, the class of bug 0012 removed, and it hides the transcript the web keeps beside the artifact.
- **The app waits for the send's `Settled` and then resolves.** That is the prototype's pending delivery in another place, invisible to the quit guard.
- **Parsing in `apply` on the loop thread.** It costs a slow frame on a 1.9 MB document against the 500 ms open budget.
- **A flat `WriteTarget` beside the existing `WriteKind`.** A comment with a session target would compile.
- **Copying the prototype's shell.** Its flat state, 22 stored modes, own write ledger, and awaited txids conflict with 0010 to 0012. Its 55 test scenarios and 16 snapshots are the spec instead.

## Open

- A resolve whose root left the shape must count as resolved. Two of the three sketches returned `None` there and would wait on the txid. The fill-in tests that case.
