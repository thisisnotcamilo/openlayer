ISSUES

# S10 - core boundaries for a session pane

- Question: does the current Rust code (the `openlayer-client` core and the `openlayer-tui` shell) hold up when a second pane, a live session transcript with a prompt composer, is added to the left of the artifact viewer?
- Answer: partly. The core holds up where it is already generic: the Electric follower, the API facade, and the `send`/`queue` call. The shell's loop holds up: one bounded channel, drain, and a 16 ms cap already give herdr's coalescing. But ADR-13's claim that the boundaries were "checked against a future tasks-and-sessions view" is not true in the code. Nothing in the core reads a transcript, the transcript lives in a Durable Stream the core cannot read, and the shell assumes one screen, one viewport, one task, and one single-line text field. ISSUES, not PASS, because of those gaps.
- Branch read: `tui-artifact-viewer` at `bfc35ba`. All `path:line` citations are at that commit. Shell paths are under `apps/openlayer-tui/`, core paths under `packages/openlayer-client-rs/`, unless a path says otherwise.
- Method: read the code only. I did not build, run, or change anything. Every claim comes from reading the source, the electric proxy routes, and the web's session hook. Nothing comes from observed runtime behavior.
- Also read: `docs/architecture.md`, `docs/decisions.md` (ADR-05, 13, 14, 18, 20, 23, 24, 29), `docs/keys.md`, `docs/spikes/S6-herdr-study.md`, `e2e/journey.ts`, `src/test_support.rs`.

## 1. Is ADR-13 true in the code?

ADR-13 says the second view "reuses the same shapes, the send and queue dispatch, and txid confirmation" (`docs/decisions.md:71-73`). Checked claim by claim:

| Claim | In the code | Verdict |
|---|---|---|
| Reuses the same shapes | The core follows two shapes only: `ShapeSpec::TaskArtifacts` and `TaskArtifactComments` (`src/sync/mod.rs:30-33`), with `ShapeRow` impls for `Artifact` and `Comment` only (`src/sync/rows.rs:131`, `:156`). `domain` has no `Session`, `Task`, or transcript type; `SessionId` is a bare `String` (`src/domain.rs:8`). | False. No session data is synced. |
| Transcript source | The web reads a transcript from a Durable Stream, `/v2/streams/sessions/:sessionId` (`apps/openlayer-electric-proxy/src/routes/streams.ts:54-84`), after an API hydrate call `durableStreams.sessions.getOrHydrate` (`apps/openlayer-ui/src/hooks/useStreamDB.ts:45-67`). The stream holds `conversation_event`, `message_start`, `text_delta`, `thinking_delta`, and block start and stop records (`apps/openlayer-ui/src/collections/stream/index.ts:15-57`). The core speaks only the Electric shape protocol (`src/sync/shape.rs`). | Missing. A second sync transport is needed. |
| Shapes for a session list | `/v2/sessions` and `/v2/events` exist only as user-wide shapes with subquery `where` clauses (`apps/openlayer-electric-proxy/src/routes/v2.ts:42-61`). ADR-03 forbids those because subset filters are ignored on them. Per-task routes exist only for artifacts and comments (`routes/v2.ts:104-121`). | Missing. Needs a proxy route, as ADR-17 added for comments. |
| Send and queue dispatch | `ApiClient::deliver_feedback` is a plain `sessions.v2.continue` call that sends any text with an intent and client ids (`src/api.rs:219-251`). | True. A composer can reuse it as is. Only its name is feedback-specific. |
| Txid confirmation | Delivery is confirmed on acceptance, not by txid, because no sessions shape is followed (`apps/openlayer-tui/src/event_loop.rs:421`). The target session is the newest by UUID, looked up once (`src/api.rs:99-111`, `event_loop.rs:96`, `:138`). | False for sends. True only for comments. |
| API operations | The generated client covers eight operations (`codegen/generate-openapi.ts:11-20`). `getOrHydrate` is not one of them. | Partly. `tasks.list` and `sessions.list` exist. |

What in the shell assumes a single artifact screen:

- **AppState** (`src/app/mod.rs:230-268`). One `artifacts` and one `comments` snapshot, one `open` artifact, one `viewport`, one `back` stack, one `session: Option<SessionId>`. There is no task id: the task is fixed before the state exists (`event_loop.rs:88-98`).
- **Screen** (`src/app/mod.rs:33-36`). Two variants, `ArtifactList` and `Viewer`. There is no notion of a pane; the screen is the whole body.
- **Viewport** (`src/app/mod.rs:76-84`). `width_cells` and `height_cells` are the terminal size (`:687-693`). Every geometry call derives the document column from the whole terminal width: `document_width` (`:601-607`), `outline_visible` and `comments_visible` (`:502-512`), `document_rows` (`:477-479`), `pane_rows` for the outline and comments (`:1060`, `:1088`).
- **The app imports the view.** `app` uses `view::layout` and the view's width constants (`src/app/mod.rs:24-27`), and `OpenArtifact` holds a `DocumentLayout` of ratatui `Line`s (`src/app/mod.rs:133`, `src/view/layout.rs:26-30`). This is fine inside the shell, but it means the geometry rules live in two places that must agree.
- **Event** (`src/app/mod.rs:270-323`). Every variant is about artifacts, comments, rasters, or writes. `SessionChanged` carries an id only and is sent once at startup (`event_loop.rs:138`).
- **Effect** (`src/app/mod.rs:326-365`). No effect subscribes or drops a shape, so the shell cannot change task or session at runtime. S6 proposed "subscribe shape" as an effect (`S6-herdr-study.md:153`); it was not built. The `Executor` holds one fixed comments handle and one artifacts receiver (`event_loop.rs:301-308`).
- **PendingKind** (`src/app/mod.rs:169-185`). `Delivery(DeliveryIntent)` has no text and no session, so an optimistic user turn cannot be drawn from it.
- **update** (`src/app/mod.rs:680-801`). One function for every event, in a 2,083-line file. It ends with `request_visible_embeds` on every event (`:800`), so each transcript event would also sweep the raster map.
- **Mode** (`src/app/mod.rs:39-73`). One global enum mixes three things: which pane holds the keys (`Outline`, `Comments`), text input (`Command`, `Search`, `Compose`), and a prompt (`ConfirmDelete`). `focus()` already untangles one case (`:494-499`). A session pane adds a fourth axis.
- **Keymap** (`src/keymap.rs:294-342`). `feed(&Mode, Key)` picks a trie from the global mode. The tries are `normal`, `visual`, and `pane` (`:207-264`). Bindings name artifact actions (`c`, `a`, `x`, `S`, `go`, `gc`). The `pending` and `count` state is global, which is correct for one router.
- **View** (`src/view/mod.rs:95-119`). `draw` splits the frame into header, body, status, and command line, and the body is either the list or the viewer. The header title, status right side, and hint all match on `Screen` (`:125-158`, `:691-726`, `:755-764`).

What does hold up:

- **The core has no terminal types**, and the check in `bun run check` enforces it (`docs/architecture.md:110`).
- **The Electric follower is generic.** `SyncClient::follow<T: ShapeRow>` is private and typed (`src/sync/mod.rs:155-184`). A sessions list is one `ShapeSpec` variant, one `ShapeRow` impl, and one public method.
- **The writes pattern** (API call, pending write, optimistic view, confirm or roll back) is the right one for prompts.
- **The loop and `update` purity** carry over unchanged (section 4).

## 2. Pane focus and layout for Session | Artifact

Today (ADR-24): the body is outline (24 + 1 border), gutter (2), document, then rail (1 + 36) (`src/view/mod.rs:45-53`, `:245-279`). The rail shows by default at 100 columns and up; the outline shows when toggled at 60 and up (`:47-51`). Focus is a mode: `Mode::Outline` and `Mode::Comments` (`docs/decisions.md:132`).

What changes:

1. **Geometry must be computed once, from the pane's rect, not the terminal.** Replace `Viewport.width_cells` as the basis with a `fn panes(width, height, &AppState) -> PaneRects` in `view` that both `update` and `draw` call. This is herdr's "geometry before render" (`S6-herdr-study.md:44`). The seed exists: `document_width` and `document_rows` are already shared free functions (`src/view/mod.rs:63-84`); they need the artifact pane's width as input instead of the terminal's.
2. **Focus becomes its own field.** Add `focus: Pane { Session, Artifact }` beside the mode. Keep `Mode::Outline` and `Mode::Comments` as sub-focus inside the artifact pane. Each pane keeps its own scroll state: the artifact keeps `Viewport`; the session pane needs its own, plus a "follow the tail" flag that turns off when the user scrolls up.
3. **Width at 80 columns.** An even split leaves about 39 columns per side, and 37 for the document after the gutter. That is too narrow for tables, code, and mockups: mockups take the column width (ADR-28), so a 37-column mockup lays out at about 296 CSS px with 8 px cells, a phone layout. Proposal: below a threshold (say 120 columns) show one pane at a time and switch with a key, like tmux zoom; at and above it, split, with the rail and outline yielding first. The threshold and the ratio are the owner's call.
4. **Toggling the session pane re-renders images.** A width change drops every raster and band (`src/app/mod.rs:1600-1616`). Opening or closing the session pane at a split width would therefore re-render every visible mockup. Either keep the artifact width fixed while the session pane toggles in narrow mode (zoom does this), or accept the cost.
5. **Graphics are not affected.** Kitty placeholders are cells placed into an area `Rect` (`src/graphics/mod.rs:314`), so a pane offset moves them with the text.
6. **Chrome.** The header and status line describe one screen (`src/view/mod.rs:125-158`, `:691-726`). With two panes, either each pane gets a one-row title (the outline and rail already have one, `pane_title`, `:86-93`) and the status line describes the focused pane, or the header names the task and the status line names the focus.

Where a session list or task picker goes:

- ADR-20 rules out a task picker for the slice (`docs/decisions.md:110-112`).
- **Session list:** inside the left pane, as the left pane's own list screen. It mirrors `ArtifactList` and `Viewer` on the right: `SessionList` then `Transcript`, with `Enter` and `q` as today. Most tasks have one or two sessions, so a list screen is cheap.
- **Task picker:** a full-screen overlay (`:task` or a `g` binding), not a pane. Switching task replaces every subscription, the back stack, and both panes, so it is a different screen and not a third column. It needs the `Effect` that subscribes and drops shapes, which does not exist yet.

## 3. Text input and a multi-line composer

What exists:

- Three single-line text modes: `Command`, `Search`, `Compose` (`src/app/mod.rs:39-73`). Each holds a `String` and handles `Insert`, `DeleteBackward`, `Submit`, `Cancel` the same way, copied three times (`:811-893`).
- The keymap sends every key in those modes through `text_input` (`src/keymap.rs:367-376`). It knows `Char`, `Backspace`, `Enter`, and `Esc`. `Left` and `Right` exist in `KeyCode` (`:53-65`) but do nothing. There is no cursor position; the draft is drawn with a fixed caret after its last character (`src/view/mod.rs:731-736`). A draft wider than the line is clipped, not scrolled.
- `DeleteBackward` pops one `char` (`src/app/mod.rs:819`, `:846`, `:869`), so a flag emoji or a letter with a combining accent takes several backspaces. The shell has `unicode-width` (`Cargo.toml:15`) but uses it only for the document (`src/view/layout.rs:13`). It has no grapheme segmentation.
- The probe detects the kitty keyboard protocol (`src/terminal/probe.rs:118`), but the guard never pushes its flags and never enables bracketed paste (`src/terminal/guard.rs:52`). `translate` drops every terminal event that is not a key or a resize (`src/event_loop.rs:270`).

**Defect found by reading, not reproduced:** without bracketed paste, pasted text arrives as keys. Terminals paste a newline as `\r`, which crossterm reads as `Enter`. In the comment line, `Enter` submits (`src/app/mod.rs:877-881`). The rest of the paste then runs as normal-mode keys, where `S` sends feedback, `dd` asks to delete, and `x` writes a deletion verdict. Pasting two lines into a comment can therefore post a partial comment and trigger actions. This is a bug in today's comment line, not only a composer concern.

What a multi-line composer needs:

1. **One text-field type** replacing the three copies: a `String` buffer, a byte cursor on grapheme boundaries, and edit operations (insert, delete back, delete word, move by grapheme and word, home, end, up and down by display line). It belongs in the shell. `unicode-segmentation` is the one new dependency.
2. **An insert mode for the composer.** `i` or `a` in the session pane enters it; `Esc` leaves it to normal mode on the composer, keeping the draft. `Enter` sends. A newline needs a key the terminal can tell apart: `shift-Enter` works only with kitty keyboard flags pushed (not possible inside tmux, `src/terminal/probe.rs:102-103`); `alt-Enter` and `ctrl-j` work everywhere. Offer `alt-Enter` and `ctrl-j` always, and `shift-Enter` when the flags are on.
3. **Bracketed paste.** Enable it in the guard and disable it in the restore. Handle `TerminalEvent::Paste(String)` in `translate` as one `Action::Paste(String)`, inserted whole with newlines kept. In normal mode a paste should be dropped with a notice, never replayed as keys.
4. **Wrapping and width.** Wrap the draft at the pane width with `unicode-width`, grow the composer up to a cap (say 8 rows), then scroll inside it. Place the caret by display column, so wide characters and emoji put it in the right cell. The terminal cursor should be shown at the caret (`Frame::set_cursor_position`), which also helps IME input.
5. **Drafts survive.** Keep one draft per session in `AppState`, so switching sessions or panes does not lose text.

## 4. Event loop and budgets under a token stream

Today (`src/event_loop.rs:161-210`): a biased `select!` over input, the bounded inbox (256), the render landings, and one deadline. After each wake it drains the inbox with `try_recv`, runs `settle`, and draws once if input arrived or 16 ms passed since the last frame. Shape snapshots reach the inbox through `forward`, which sends one event per `watch` change (`:233-246`).

What a high-rate token stream would do:

- **If each delta became one `Event`,** the producer would fill the 256 slots and then wait, which is safe backpressure. But each delta would run `update`, and `update` runs `request_visible_embeds` on every event (`src/app/mod.rs:800`). Draws stay capped at about 60 per second, so the frame count is fine; the cost is the per-event work.
- **If the core publishes snapshots on a `watch`, like shapes do,** intermediate states are dropped when the UI is busy, and the loop sees at most one transcript event per turn. This is herdr's capacity-1 render lane that drops stale frames (`S6-herdr-study.md:38`), and openlayer already has it for shapes. This is the right shape.
- **The publish must not copy the transcript.** `Follower::publish` clones every row into a new `Vec` on each `up-to-date` (`src/sync/mod.rs:408-412`). That is fine for artifacts. For a transcript published 60 times a second, it would copy the whole history each time. The transcript snapshot should hold finished turns as `Arc<Turn>` and replace only the streaming tail, so a publish costs O(turns) pointer copies plus the tail.
- **Layout must be incremental.** The artifact layout is rebuilt per document and width (`src/view/layout.rs:1-5`). A transcript should lay out each finished turn once per width and cache it, and re-parse and lay out only the streaming turn. pulldown-cmark parsed the 369 KB `long` artifact in about 10 ms (ADR-03), so re-parsing one turn of a few KB each frame is well under a millisecond.
- **Keys stay first.** The `biased` select picks input before the inbox (`src/event_loop.rs:163-165`), and input frames bypass the 16 ms cap (`:192`). A keypress waits at most for one drain, one `settle`, and one draw. With O(tail) work per transcript event, the 16 ms keypress budget (ADR-14) holds.
- **Uploads keep moving.** `graphics.pump` runs after every turn (`src/event_loop.rs:206`), so a streaming transcript makes uploads progress faster, not slower.
- **The 100 ms live-update budget** is met by the 16 ms cap.

What herdr suggests (S6, section 2):

- A dirty flag that coalesces many sources into one wakeup (`RenderSignal`). Our equivalent is the `watch` channel plus the `dirty` flag in the loop. Adopt.
- A render lane of capacity one that drops stale frames. Our equivalent is the `watch`. Adopt for the transcript.
- Input frames immediate, background frames at most every 16 ms. Already done.
- herdr's client draws once per event because its server paces frames. We have no server pacing, so we keep the drain. Already done.

One unknown: how often the Durable Stream delivers deltas per HTTP chunk. If it sends one delta per SSE event, the core's reader should still batch every event already read from the socket into one publish.

## 5. A sessions module in the core

**Where:** a new top-level `openlayer_client::sessions` module, sibling of `sync`, not inside it. `sync` is the Electric protocol; a transcript needs the Durable Stream protocol, plus the hydrate call, plus folding deltas into turns. Putting that in `sync` would make `sync` mean two protocols. The session list, which is plain Electric rows, goes through `sync` as a new `ShapeSpec` and is re-exported from `sessions`.

**What it hides:** the API hydrate call; the Durable Stream reader (offsets, live SSE or long-poll, resume after a drop, backoff, signed-out handling); decoding each record type; folding `message_start`, `text_delta`, `thinking_delta`, and block stops into turns; tool calls and results; coalescing publishes; optimistic user turns; and confirming a send when its `message_id` appears in the stream. `deliver_feedback` already sends a `message_id` (`src/api.rs:229-235`), so confirmation can match it instead of a txid, if the stream echoes it (not checked).

**Interface sketch** (signatures only):

```rust
pub struct SessionsClient { /* api, sync, http, credential */ }

impl SessionsClient {
    pub fn new(environment: Environment, credential: Credential) -> Result<Self>;

    /// Sessions of one task, newest first, kept live.
    pub fn list(&self, task: TaskId) -> ShapeHandle<SessionSummary>;

    /// Hydrates, then follows one session's transcript until every receiver is dropped.
    pub fn follow(&self, session: SessionId) -> TranscriptHandle;
}

pub struct TranscriptHandle { /* watch receivers, send state */ }

impl TranscriptHandle {
    pub fn transcript(&self) -> watch::Receiver<Arc<Transcript>>;
    pub fn status(&self) -> watch::Receiver<SyncStatus>;

    /// Shows the turn at once as pending; resolves when it appears in the stream.
    pub async fn send(&self, text: &str, intent: DeliveryIntent) -> Result<SendOutcome>;
}

pub struct SessionSummary {
    pub id: SessionId,
    pub task_id: TaskId,
    pub title: Option<String>,
    pub state: SessionState,
    pub created_at_ms: i64,
}

pub enum SessionState { Idle, Running, Waiting, Ended }

pub struct Transcript {
    /// Finished turns never change, so a publish copies pointers, not text.
    pub turns: Vec<Arc<Turn>>,
    /// The turn still streaming, if any; replaced on every publish.
    pub streaming: Option<Arc<Turn>>,
    pub pending: Vec<PendingPrompt>,
    pub revision: u64,
}

pub struct Turn {
    pub id: TurnId,
    pub role: Role,
    pub blocks: Vec<TurnBlock>,
    pub created_at_ms: i64,
}

pub enum TurnBlock {
    Text(String),
    Thinking(String),
    ToolCall { id: String, name: String, input: serde_json::Value },
    ToolResult { call_id: String, content: String },
}

pub enum SendOutcome { Sent, Queued, Rejected(String) }
```

Five public items do the work; the protocol, folding, and coalescing stay private. The shell sees the same `watch` plus `status` pair it already forwards for shapes (`src/event_loop.rs:110-117`), so `forward` works unchanged.

In the shell, this implies:

- `Event::TranscriptChanged(Arc<Transcript>)`, `Event::SessionsChanged(Arc<Snapshot<SessionSummary>>)`, and `Event::PromptSettled { write, outcome }`.
- `Effect::FollowSession(SessionId)`, `Effect::DropSession(SessionId)`, and `Effect::SendPrompt { write, session, text, intent }`. The `Executor` keeps a map of handles by session in place of fixed fields.
- `PendingKind::Prompt { session, text }`, so the optimistic turn can be drawn.
- `S` and `Q` keep exporting comments; they call the same `send` with the exported markdown.
- Split `src/app/mod.rs` into an artifact sub-state and a session sub-state, each with its own `update`, under one router. The router stays single, as S6 decided (`S6-herdr-study.md:102`).

## 6. Tests

How the existing tests extend:

- **State tests** (`src/app/tests.rs`, 47 tests). The `Harness` builds an `AppState`, sends events, and presses keys through the real keymap (`src/test_support.rs:256-290`). Add fixture builders `session_summary(...)` and `transcript(turns)` beside `markdown_artifact` and `comment` (`:166-220`). Example cases: a prompt typed with `i`, `alt-Enter`, and `Enter` yields one `Effect::SendPrompt` with a newline in the text; a `TranscriptChanged` while scrolled up keeps the scroll, and at the bottom it follows the tail; a pasted `Paste("a\nS")` in normal mode emits no `DeliverFeedback`; `Esc` in insert mode keeps the draft.
- **Keymap tests** (`src/keymap.rs`, 13 tests, `feed_all` at `:400-405`). Add insert-mode cases: grapheme-aware backspace, word motions, and that `Enter`, `alt-Enter`, and `ctrl-j` map to the right actions.
- **insta snapshots** (`src/view/tests.rs`, 23 tests, 20 snapshots at 80x24 and 160x48). Same `TestBackend` and naming: `session_and_viewer_160x48`, `session_only_80x24`, `artifact_only_80x24` (narrow, zoomed), `transcript_streaming_partial_turn_80x24`, `composer_three_lines_with_wide_characters_80x24`, `focused_session_pane_160x48`. A wide-character snapshot is the only check on caret placement.
- **Core tests.** A `sessions` fold test fed recorded Durable Stream records, compared with what the web's `streamSchema` fold produces for the same records: the same golden approach as anchor parity (`tests/anchor_parity.rs`). A devstack test like `tests/devstack_sync.rs` that follows a session, sends a prompt, and sees its turn.
- **The journey** (`e2e/journey.ts`). Add steps that use the existing tmux and psql helpers:
  1. Focus the session pane and wait for the transcript header.
  2. Type a prompt with a unique marker, send it, then poll `conversation_events` or `queued_messages` for it. The send step already does this query (`e2e/journey.ts:177-188`).
  3. Wait for the marker in the session pane: the stream echoed the turn.
  4. Paste two lines with tmux `paste-buffer -p` (bracketed) and check that one prompt holds both lines and that no feedback was sent.
  5. Repeat the layout checks at 80 columns. Today the journey runs only at 160x48 (`e2e/journey.ts:51`).
- **Agent replies in the journey** need something that writes assistant deltas to the stream. Without a running agent the journey can only check the user's own turn.

## Risks

1. **A second sync protocol in the core.** The Durable Stream reader is as large as the Electric one (S1 was about 430 lines) and has no Rust client to reuse. It needs its own spike, like S1, against the devstack.
2. **The proxy has no per-task session or events route.** Following `/v2/sessions` or `/v2/events` downloads every row the user can see, because of the subset-filter bug (ADR-03). A per-task route is a server change, like ADR-17.
3. **The paste defect exists today.** Pasting multi-line text into the comment line submits early and runs the rest as commands (section 3).
4. **Width.** At 80 columns two panes do not fit usefully, and toggling a split re-renders every visible image (section 2).
5. **`app/mod.rs` size.** At 2,083 lines with one `update`, adding sessions there without a split will slow every later change.
6. **Memory.** A long transcript is held twice if both the core snapshot and the shell layout keep full text. Lay out from the `Arc<Turn>`s and keep the layout per turn. Measure against the 400 MB budget (ADR-18) with a long OD-97 session.

## Open questions only the owner can answer

1. Is the transcript read from the Durable Stream (live deltas, as the web does), from Electric `conversation_events` rows (finished turns only, simpler, no token streaming), or both?
2. Below what width does the TUI show one pane at a time, and what is the split ratio above it?
3. Which pane is focused at startup, and what key switches panes (`ctrl-w h`/`l`, `Tab`, or something else)?
4. Is a task picker now in scope, given ADR-20 rules it out?
5. Which key inserts a newline in the composer: `alt-Enter`, `ctrl-j`, `shift-Enter` where available, or all three?
6. Does the composer send while the agent runs (queue by default), or does it block until the session is idle?
7. Are tool calls and thinking shown in the transcript, collapsed, or hidden for the first version?
8. Should the paste defect in the comment line be fixed now, before any session work?

## Not checked

- I did not run anything. Costs in section 4 are estimates from the code and the S1 parse numbers.
- I did not read the Durable Stream wire format or check whether a sent prompt's `message_id` appears in the stream.
- I did not check the paste defect in a terminal; it follows from the guard, `translate`, and crossterm's mapping of `\r` to `Enter`.
