PASS

# S6 - herdr architecture study

- Question: does herdr's architecture give openlayer-tui patterns to adopt for the core/shell split, the event loop, and tests, and which should we reject?
- Answer: yes. herdr has strong patterns for the event loop, terminal setup and restore, frame pacing, kitty graphics bookkeeping, and state-level tests. Its crate layout is a poor model: one large crate, and ratatui types reach into its "core". We take the patterns and reject the layout.
- herdr commit read: `fc0f99a5c54e40e60270c4f91c20ebaef03bb924` (https://github.com/herdrdev/herdr, version 0.9.5). All `path:line` citations below are at this SHA.
- Method: shallow clone to `/tmp/s6-herdr`, read the source directly. I did not build or run it, because the build needs Zig 0.16 for the vendored libghostty-vt. Every claim below comes from reading the code. Nothing comes from observed runtime behavior.
- Primary sources also read: the ratatui docs "The Elm Architecture" and "Component Architecture" (ratatui.rs/concepts/application-patterns), the crossterm `EventStream` docs (docs.rs), and `src/event/stream.rs` on crossterm master.

## 1. Process and crate layout

- **One binary, two processes.** `herdr` runs both as a headless server (`herdr server`, which owns the PTYs, the agent detection, and the session) and as a thin TUI client that attaches over a local socket. `src/main.rs:511` dispatches on argv. The server/client split is herdr's real "core vs UI" boundary. It is a process boundary, not a crate boundary.
- **One crate.** The workspace has the root crate plus one FFI crate, `crates/ghostty-vt` (`Cargo.toml:23-25`). Everything else, about 330k lines, lives in `src/` as modules of a single crate (`src/main.rs:14-65`).
- **The "core" depends on ratatui.** Server state and logic import `ratatui::layout::Rect` (`src/app/mod.rs:46`). The server renders pane surfaces into ratatui buffers for its clients (`src/server/render_stream.rs`, `src/ui.rs:52-108`). The protocol frame type converts from a ratatui `Buffer` (`src/client/shell/composition.rs:147`). Nothing in the build stops UI code from leaking into server logic.
- **Separation by convention.** `AGENTS.md:30-31` states "State is separated from runtime" and "Render is pure". `AGENTS.md:66-80` says shared runtime facts belong in the server and "TUI presentation state" (selection, modals, scroll, colors) belongs in the client. A Python script enforces part of this: `scripts/test_ui_hot_path_architecture.py:1-40` greps `src/ui` and `src/server/render_stream.rs` for forbidden calls such as aggregate terminal state, process-tree inspection, and screen snapshots.
- **UI-free vs UI.**
  - UI-free in intent: `src/app/state.rs` (`AppState`, pure data, `src/app/state.rs:898`), `src/workspace.rs`, `src/layout.rs`, `src/detect`, `src/persist`, `src/protocol`, `src/config`.
  - UI: `src/client/shell/*` (client presentation state, input routing, composition), `src/ui/*` (widgets), and `src/protocol/render_ansi.rs` (frame-to-ANSI encoder).

## 2. Event loop

The client loop is `run_client_loop` in `src/client/mod.rs:437`.

- **Runtime.** It uses a `current_thread` tokio runtime (`src/client/mod.rs:344`). All UI state lives on that one thread, and nothing in the client state is `Send` or locked.
- **Producers are OS threads, not async tasks.**
  - Stdin: a dedicated thread reads raw bytes from the locked stdin and frames them with herdr's own parser, `crate::raw_input::RawInputByteFramer` (`src/client/input.rs:80-200`). It does not use crossterm's `EventStream` or `event::read`; a repo-wide grep finds no use of either. herdr needs the raw bytes to catch OSC/APC replies (theme colors, cell size, kitty graphics acknowledgements) and to forward unparsed input to panes. It also handles ESC disambiguation itself with idle-flush timeouts (`src/client/input.rs:127-160`).
  - Resize: a thread polls every 100 ms and combines that with a SIGWINCH flag (`src/client/terminal_geometry.rs:180`).
  - Server socket readers: one thread per endpoint, using nonblocking reads (`src/client/transport.rs:35-46`).
- **Channels and backpressure.** All producers feed one bounded `tokio::sync::mpsc::channel::<ClientLoopEvent>(256)` (`src/client/mod.rs:533`) through `blocking_send` (`src/client/input.rs:172`). When the UI falls behind, the producer threads block, which pushes the pressure back to the kernel buffers. That is real backpressure, and no queue grows without bound. `ClientLoopEvent` is one enum covering stdin, resize, server messages, supervisor events, and timers (`src/client/events.rs:4-37`).
- **The select.** `tokio::select! { biased; power, timer, supervisor, event_rx }` (`src/client/mod.rs:829-837`).
- **Timers.** There are no per-feature tokio timers. The loop computes one deadline from `shell.timer_delay(now)`, which takes the minimum of the autoscroll and repaint deadlines, capped at 100 ms (`src/client/shell/state.rs:1882-1890`). `ClientLoopTimer` makes sure incoming events cannot postpone a deadline that is already armed (`src/client/timer.rs:12-19`), and a unit test covers this (`src/client/timer.rs:31-55`). Side effect: the client wakes every 100 ms even when idle.
- **Redraw scheduling on the client.** Rendering is synchronous inside the event handler. Input handling returns an outcome with `repaint: bool` (`src/client/shell/state.rs:260-268`). The loop then calls `shell.compose(cols, rows)` only when `repaint` is set (`src/client/mod.rs:924-932`) and presents the frame right away.
  - The client has no frame-rate cap and does not drain the queue before rendering.
  - Frame rate is paced upstream instead. The server caps renders at `MIN_RENDER_INTERVAL = 16ms` (`src/app/mod.rs:39`, `src/app/runtime.rs:74-94`).
  - The server lets input-driven renders exceed that cap: up to 16 renders within 16 ms for a pane that received input in the last 32 ms (`src/server/headless.rs:169-171`, `src/server/headless/render.rs:4-33`). Typing gets immediate frames. Background output coalesces to about 60 fps.
- **Damage coalescing.** `RenderSignal` (`src/render_signal.rs:14-120`) is a dirty flag (an `AtomicBool` plus a mutexed set of sources). `request_*` returns true only when the signal becomes pending or when an "immediate" (visible) source joins. Fifty hidden-pane updates therefore produce one wakeup (`src/render_signal.rs:143-153`). `take()` swaps the request out atomically.
- **Slow consumers.** The server writes to each client through two lanes: a reliable control lane, and a render lane with capacity one whose pending frame is dropped when a newer one arrives (`src/server/client_transport.rs:134-147`). Stale frames are never queued.
- **Output.** `BlitEncoder` (`src/protocol/render_ansi.rs:1-27`, `:60-140`) diffs each frame against the previous one, writes only the changed runs, wraps the frame in synchronized output (`CSI ? 2026 h/l`), and hides the cursor during the paint. herdr does not use `ratatui::Terminal::draw`. It renders widgets into a bare `Buffer::empty` (`src/client/shell/composition.rs:207`), converts the buffer to its own `FrameData`, and diffs that. The write to stdout is synchronous on the loop thread (`src/client/state.rs:549-592`). On a write error the encoder keeps its previous frame and sets `repaint_pending`, so the next frame is a full redraw (`src/client/state.rs:582-586`).

## 3. State model

- **Server: one owner.** `AppState` holds the workspaces, tabs, panes, mode, and toasts as plain data (`src/app/state.rs:898-923`). Background threads never mutate it. They send `AppEvent`s over a channel (`src/events.rs:1-5`, `:76-160`). Mutation happens in `app/actions.rs` and `app/api*.rs`.
- **Geometry before render.** `compute_view` computes geometry and writes it back into `app.view` (`src/ui.rs:89-108`). Render functions then take `&AppState`.
- **Client: one presentation struct.** `ClientShellState` (`src/client/shell/state.rs`, 1.9k lines, plus about 40 sibling files under `src/client/shell/`) holds the server snapshot (`ClientShellSnapshot`, a full read model with a `revision`), the pane surface, and all local state: mode, overlay, selection, scroll, and hit map.
  - Snapshots are applied whole: `set_snapshot` and `set_pane_surface`.
  - `compose` refuses to draw when the surface revision does not match the snapshot revision (`src/client/shell/composition.rs:181-193`). This prevents torn frames between the two streams.
- **Render is not strictly pure.** `render_shell` receives `&mut` scroll offsets and reveal flags (`src/client/shell/composition.rs:208-236`), and `compose` writes `self.hits` (the mouse hit map) as a by-product. This is the StatefulWidget exception that the ratatui TEA page allows.
- **Relation to ratatui's patterns.** herdr is closer to Elm (one model, events in, an outcome struct of side effects out: `requests: Vec<ClientMessage>`, `actions`, `repaint`) than to ratatui's Component pattern. It has no `Component` trait and no per-widget event handlers. The ratatui TEA page recommends this shape: `update(model, msg) -> Option<Message>` with a pure `view`. herdr's `handle_raw_events(&mut self, events) -> ClientShellInput` is the same idea with an effect list in place of a follow-up message.

## 4. Keybinding and modal input

- **Modes are an enum.** `ClientShellMode { Terminal, Prefix, Navigate, Resize, Copy }` (`src/client/shell/state.rs:271-277`). Overlays (help, rename, confirm, settings) sit on top of the mode as `Option<ClientShellOverlay>`.
- **Routing order.** `route_key_press` (`src/client/shell/input.rs:605-740`) is a single prioritized function: paste shortcut, then blocking overlays, then the popup pane, then other overlays, then a `match self.mode`. Each mode either consumes the key or returns a target pane to forward it to.
- **Configurable bindings.** `Keybinds` is a flat struct with one `ActionKeybinds` per action, parsed from TOML labels such as `"ctrl+b"` (`src/config/keybinds.rs:341-410`, parser at `:1281`). Bindings resolve through `resolve_direct_binding` and `resolve_prefix_binding`.
- **Vim keys are hard-coded.** Copy mode is the vim-like mode. It is a hard-coded `match` on characters: `h j k l g G 0 $ ^ / ? n N w b e W B E v V y q` and `ctrl+b/f/u/d` (`src/client/shell/copy_mode.rs:104-260`). It has no count prefix, no operator-pending state, and no `:` command line. Word motions are requested from the server asynchronously (`request_copy_motion`), so they cost a round trip.
- **Key releases.** The press-to-release "lease" tracking (`src/client/shell/input.rs:388-440`) makes sure a key release reaches whoever consumed the press. openlayer-tui does not forward keys to PTYs, so it does not need this.

## 5. Terminal capabilities, graphics, resize, cleanup

- **Startup probe.** `setup_terminal_with_capabilities` (`src/client/terminal_setup.rs:44-129`) calls `ratatui::init()`, pushes kitty keyboard flags, then writes `CSI ?1016$p CSI ?u CSI c` (pixel mouse, kitty keyboard, DA1) and reads stdin directly with `poll` until the DA1 reply arrives or `HOST_CAPABILITY_QUERY_TIMEOUT = 250ms` passes (`src/client/terminal_setup.rs:153`, `:174-231`).
  - DA1 is a sentinel: every terminal answers it, so the loop normally ends after one round trip.
  - Any user input read during the probe is buffered and replayed into the stdin thread (`initial_host_input`, `src/client/input.rs:110-160`), so keys typed early are not lost.
- **Restore.** `TerminalGuard` is RAII (`src/client/terminal_setup.rs:137-150`, `Drop` at `:889-903`). An `AtomicBool` "restore claimed" makes the restore run exactly once, whichever path triggers it: explicit `restore()`, `Drop`, or the panic hook. `panic_restore()` returns a `Send + Sync` closure that the code installs before the runtime starts (`src/client/mod.rs:335-341`, `src/client/terminal_setup.rs:857-874`).
  - SIGINT, SIGTERM, and SIGHUP set a quit flag through `ctrlc` with the `termination` feature (`src/client/mod.rs:352-358`).
  - The restore deletes the kitty images it placed (`src/client/terminal_setup.rs:689`), pops the keyboard flags, disables paste, focus, and mouse reporting, then calls `ratatui::try_restore()` (`:683-727`).
  - The terminal is restored before the final error is printed (`src/client/mod.rs:374`).
- **Kitty graphics.** herdr relays kitty images from pane programs and its own surfaces.
  - It uses direct placements: `CUP` then `a=p,i=..,p=..,c=..,r=..,z=..,C=1,q=2` (`src/kitty_graphics.rs:458-472`). It does **not** use Unicode placeholders (no `U=1`, no U+10EEEE).
  - Image ids come from a content hash: pane plus image signature hashed into a fixed id range (`src/kitty_graphics.rs:404-424`).
  - Uploads are chunked at 3072 raw bytes (`src/kitty_graphics.rs:22`, `:699-720`) and use `q=2`, which suppresses acknowledgements.
  - When the terminal can read local files, uploads go through temp files (`t=t` / `t=f`), not inline base64 (`src/client/frame_output.rs:52-73`, `src/kitty_graphics.rs:427-437`).
  - Graphics bytes are spliced in before the synchronized-output end marker and wrapped in `ESC 7` / `ESC 8`, which save and restore the cursor (`src/client/frame_output.rs:42-80`). Text and images therefore land in the same atomic frame.
  - Placement diffs re-emit only the placements that moved (`encode_placement_update`, `src/kitty_graphics.rs:129`).
- **Resize.** A poll thread reports `Resize(cols, rows, px_w, px_h, exact)` as a loop event. Pixel size comes from the ioctl, with a `CSI 16 t` query as fallback. A changed size makes the encoder do a full redraw (`src/protocol/render_ansi.rs:89-92`).

## 6. Testing

- **State-level tests are most of the suite.** For example `src/client/shell/tests/copy.rs:1803-1835`:
  1. Construct `ClientShellState` from the default config.
  2. Load it with a fixture snapshot from `src/client/shell/tests/mod.rs:10`.
  3. Feed input with `handle_input_bytes(b"v")` or `handle_raw_events`.
  4. Assert on mode, selection, and the requests it emitted.

  These tests need no terminal, async runtime, or server. About 20 such files live under `src/client/shell/tests/`, including a 2.1k-line `input_conformance.rs`. `AGENTS.md:155` makes `AppState::test_new()` the rule for server state.
- **TestBackend is used sparingly.** `src/ui/tab_surface.rs:215-286` draws into `Terminal::new(TestBackend)` and asserts with `contains` on the joined cell symbols. herdr does not use insta or golden-file snapshots (no `insta` in `Cargo.toml`).
- **Encoder tests.** Byte-level tests check the ANSI and kitty encoders with substring asserts (`src/kitty_graphics.rs:725-850`, `src/client/frame_output_tests.rs`).
- **Black-box integration tests.** `tests/*.rs` spawn the real binary in a PTY (`portable_pty`), drive it over the socket protocol (`tests/support/mod.rs:292-440`), and rebuild the visible screen from raw output bytes with a real VT parser (`tests/support/terminal_screen.rs:20-73`). This checks what the user would see, including partial redraws (`:75`).
- **Architecture tests.** `just ui-hot-path-architecture-test` runs the grep-based guard from section 1. Frozen wire fixtures and digests lock the protocol (`AGENTS.md`, section "Stable client endpoint contract").
- **CI.** `.github/workflows/ci.yml` runs `cargo fmt --check`, `cargo clippy -D warnings`, and `cargo nextest` on Linux, macOS, and Windows (`ci.yml:52-205`, `justfile:6-55`). Release work also runs render benchmarks (`just bench-render-scale`, `just bench-release-smoke`, `AGENTS.md:38-60`). There is no timing assertion in CI. `AGENTS.md:56` prefers deterministic architecture tests to wall-clock limits.

## 7. Errors, logging, config

- **Errors.** Each layer has a hand-written enum: `ClientError { ConnectionFailed, HandshakeRejected, ServerShutdown, ConnectionLost, Protocol }` with a user-facing `Display` that includes the next action to take (`src/client/errors.rs:7-60`). herdr uses neither `anyhow` nor `thiserror`. `AGENTS.md:253` forbids `unwrap()` in production code, and poisoned mutexes are recovered with `unwrap_or_else(PoisonError::into_inner)` (`src/render_signal.rs:38-41`).
- **Logging.** `tracing` writes to a file, never to the terminal it draws on. The filter is `HERDR_LOG`, defaulting to `herdr=info` (`src/logging.rs:12-30`), and old log files are rotated out (`:393-405`). Domain events go through named helper functions (`logging::pane_spawned` and similar, `src/logging.rs:41-380`), which keeps field names consistent.
  - `HERDR_RENDER_PROF` turns on an in-process profiler with counters and durations per window (`src/render_prof.rs:1-40`). `BlitEncoder` uses it to count scanned cells, changed cells, and bytes (`src/protocol/render_ansi.rs:94-120`).
- **Config.** TOML is parsed with `serde_ignored`. Unknown keys and invalid values become `diagnostics: Vec<String>`, never a startup failure (`src/config/io.rs:131-171`). The diagnostics appear in the UI as a dismissible notice (`with_startup_config_diagnostic`, `src/client/mod.rs:196-201`). A read error falls back to the defaults and records a diagnostic (`src/config/io.rs:142-149`).

## Primary sources: what they imply for us

- **ratatui TEA.** One model, `update` returns follow-up messages, and `view` must be pure, "for a given state of the model, the view function should always produce the same visual output", with `StatefulWidget` as the allowed exception. herdr follows this in substance. We should too, but we should return effects (HTTP calls, sync subscriptions) as data instead of follow-up messages.
- **ratatui Component pattern.** Its strengths are encapsulation and events routed to each component. It does not discuss drawbacks. herdr does not use it, and with good reason: modal vim input needs one central router that knows the mode and the focus. Spreading key handling across components fights that.
- **crossterm `EventStream`.** It needs the `event-stream` feature. On `Pending` it spawns a thread that blocks in crossterm's global internal `poll` and wakes the task (crossterm `src/event/stream.rs:87-135`). It yields only events crossterm's parser knows. herdr skips it because it needs raw OSC/APC replies.
  - For openlayer-tui, `EventStream` is acceptable if all capability probing (DA1, kitty graphics `a=q`, cell size) happens synchronously before the stream starts, the way herdr probes before it starts its reader.
  - Risk to check in the graphics spike: if we ever send a kitty command without `q=2`, the reply may come back as stray key events.

## Adopt / Adapt / Reject

| herdr pattern | Verdict | openlayer-tui mapping |
|---|---|---|
| One UI thread on a `current_thread` runtime; all producers send into one bounded mpsc of an event enum (`src/client/mod.rs:344`, `:533`) | **Adopt** | `shell::event_loop` owns `AppState`. Sync, HTTP, decode, and render workers send `CoreEvent` into one bounded channel. Bounded, so a slow UI slows producers instead of growing memory. |
| Single deadline timer from state; incoming events cannot postpone an armed deadline (`src/client/timer.rs`) | **Adopt** | Same, but with no 100 ms idle wakeup: sleep forever when no deadline exists. Saves CPU and battery. |
| Dirty flag plus coalescing; render only when `repaint` (`src/render_signal.rs`, `src/client/shell/state.rs:262`) | **Adapt** | `update` returns `Effects { redraw: bool, .. }`. The loop also **drains the channel** (`try_recv` until empty) before it draws one frame. herdr's client does not need to drain because its server paces frames. We have no server pacing, and Electric bursts would otherwise draw once per message. |
| Input bypasses the frame cap; background work is capped at 16 ms (`src/server/headless/render.rs:4-33`) | **Adopt** | Keypress: draw at once (the 16 ms budget). Sync or decode results: draw at most every 16 ms. This is the right split for our 16 ms and 8 ms budgets. |
| Render-lane capacity 1, drop stale frames (`src/server/client_transport.rs:139`) | **Adapt** | For image decode and raster results, keep only the latest request per viewport and cancel superseded work. |
| Custom `BlitEncoder` replacing `ratatui::Terminal` (`src/protocol/render_ansi.rs`) | **Reject for now** | Needed only because herdr streams frames over a wire. `ratatui::Terminal` already diffs buffers. Use `Terminal::draw` and wrap it in synchronized output (`CSI ?2026`). Revisit only if profiling shows diff cost over budget. |
| Graphics spliced inside the sync-output frame with `ESC 7`/`ESC 8` (`src/client/frame_output.rs:42-80`) | **Adopt** | Emit kitty placement and upload bytes in the same synchronized frame as the text, after ratatui's flush. With Unicode placeholders this matters less, but it still applies to uploads and deletes. |
| Content-hash image ids, `q=2`, chunked uploads, temp-file transport (`src/kitty_graphics.rs:22`, `:404-437`) | **Adopt** | The core `raster_cache` keys rasters by content hash and maps the hash to a kitty id. Upload once and place many times. Prefer `t=t` temp-file upload when the terminal is local, and fall back to chunked `t=d`. |
| Direct placements (`a=p` with CUP) | **Reject** | We decided on Unicode placeholders: scrolling then moves images through ratatui's cell diff with no per-frame placement commands, which serves the 8 ms scroll budget. |
| Raw-byte stdin thread with its own parser (`src/client/input.rs:80`, `src/raw_input.rs` 3.8k lines) | **Reject** | Required for a multiplexer that forwards keys to PTYs. We are not one. Use crossterm `EventStream` with kitty keyboard flags, and probe capabilities synchronously before starting it. |
| Startup capability probe ending on the DA1 sentinel, replaying buffered input (`src/client/terminal_setup.rs:174-231`) | **Adopt**, with a lower timeout | Probe kitty graphics (`a=q`), cell pixel size (`CSI 16 t`), and DA1 in one write, and stop at DA1. herdr's 250 ms timeout would break our 150 ms cold-start budget on a silent terminal. Use about 50 ms, or run the probe in parallel with the first network fetch and draw the first frame text-only. |
| `TerminalGuard` RAII, restore exactly once via atomic claim, panic hook installed before the runtime, `ctrlc` with `termination` (`src/client/terminal_setup.rs:137`, `:857-903`; `src/client/mod.rs:335-358`) | **Adopt** | Copy almost verbatim. Also delete our kitty images on exit. |
| Pure-data `AppState`; background threads send events and never mutate (`AGENTS.md:30`, `src/events.rs`) | **Adopt** | Core state types hold no I/O handles. Sync tasks send diffs as events, and only the loop applies them. |
| Snapshot plus revision; refuse to compose torn state (`src/client/shell/composition.rs:181-193`) | **Adapt** | Electric shapes give us offsets per shape. A view that joins several shapes (task with artifacts and comments) should draw only once all of them reach the "up-to-date" control message after a resync, so the user never sees half-applied data. |
| `update` returns an outcome struct listing effects (`ClientShellInput { repaint, requests, actions }`) | **Adopt** | `fn update(&mut State, Event) -> Effects`. Effects are data that the shell runs on tokio. This makes `update` testable without a runtime. |
| Mode enum plus one prioritized `route_key_press` (`src/client/shell/input.rs:605-740`) | **Adopt** | `Mode { Normal, Visual, Command, Insert }`. Overlays take priority over the mode. Keep one router, not per-component handlers. |
| Flat `Keybinds` struct with a field per action (`src/config/keybinds.rs:352-410`) and a hard-coded vim `match` (`src/client/shell/copy_mode.rs:104-260`) | **Reject** | Too rigid for vim grammar. Use a keymap trie (mode, key sequence) to `Action`, plus a count-prefix and pending-operator state machine. `:` commands parse into the same `Action` enum. |
| Single crate with ratatui types in "core" (`src/app/mod.rs:46`) | **Reject** | Two crates: `openlayer-tui-core` with no ratatui or crossterm dependency (a CI check on `cargo tree` enforces it), and `openlayer-tui` as the shell. herdr needed a grep script to approximate what a crate boundary gives for free. |
| Grep-based hot-path architecture test (`scripts/test_ui_hot_path_architecture.py`) | **Adapt** | We get most of it from the crate boundary. Keep one test that forbids blocking I/O (`std::fs`, `reqwest`) inside `view` modules. |
| State-level tests: build state, feed events, assert (`src/client/shell/tests/copy.rs:1803`) | **Adopt** | Most of our tests. Drive the keymap and `update` with key sequences such as `"Vjj:comment"` and assert on `State` and `Effects`. |
| `TestBackend` with `contains` asserts (`src/ui/tab_surface.rs:263-280`) | **Adapt** | Use `TestBackend` with `insta` snapshots of the buffer, which herdr lacks. Pixel-exact UI review needs reviewable full-frame snapshots, not substring checks. |
| PTY black-box tests with a VT parser rebuilding the screen (`tests/support/terminal_screen.rs`) | **Adopt** | A few end-to-end tests: spawn `openlayer-tui` under a PTY against a fake Electric/API server, rebuild the screen with the `vt100` crate, and check cold start to first frame plus key flows. Measure the budgets here, outside of CI pass/fail, following herdr's advice against wall-clock asserts (`AGENTS.md:56`). |
| Opt-in render profiler by env var (`src/render_prof.rs`) | **Adopt** | `OPENLAYER_TUI_PROF=1` records key-to-frame and scroll-frame durations, which is how we check the 16/8/150 ms budgets. |
| Error enums with actionable `Display`; no `unwrap`; poison recovery (`src/client/errors.rs`) | **Adopt** | `thiserror` in core, and errors rendered as UI notices following the repo's ui-copy rules. |
| File-only `tracing` with an env filter (`src/logging.rs:12-30`) | **Adopt** | Never log to the terminal we draw on. |
| Lenient config: unknown keys become diagnostics shown in the UI (`src/config/io.rs:131-171`) | **Adopt** | Same. A bad config never blocks startup. |
| Client/server process split | **Reject** | Persistent PTYs need it. We have none, and the openlayer API is our "server". |

## Proposed module skeleton

### Crate `openlayer-tui-core` (no ratatui, no crossterm; tokio and reqwest allowed)

- `auth` - load and refresh the bearer token; attach it to requests.
- `api` - generated client for the openlayer API contract.
- `sync::shape` - one Electric shape stream (offset, handle, live long-poll, resync on 409).
- `sync::store` - apply shape diffs to typed tables; report which rows changed.
- `domain` - task, session, artifact, comment, and host types, plus their joins over `sync::store`.
- `markdown::blocks` - parse artifact markdown into a block model with stable block ids and source line ranges, for range comments.
- `render::raster` - turn blocks that need pixels (diagrams, images, math) into RGBA rasters off the UI thread.
- `render::cache` - content-hash keyed raster cache with a byte budget and eviction.
- `state` - `AppState`: pure data for views, selection, and modes, with no I/O handles.
- `update` - `fn update(&mut AppState, Event) -> Effects`; all state transitions.
- `effects` - the `Effect` enum (fetch, mutate, subscribe shape, rasterize) and its executor trait, so tests can stub it.
- `keymap` - mode-aware key-sequence trie, count prefix, pending operator, `:` command parser; outputs `Action`.
- `error` - core error enum with user-facing messages.

### Crate `openlayer-tui` (shell, disposable)

- `main` - parse args, load config, init logging, install the terminal guard and panic hook, start the runtime.
- `terminal::guard` - RAII setup and restore, restore-once claim, panic and signal restore, kitty image cleanup.
- `terminal::probe` - one-shot capability probe (DA1 sentinel, kitty graphics `a=q`, cell pixel size) with a short timeout and replay of buffered input.
- `event_loop` - `current_thread` select over crossterm `EventStream`, the core event channel, and one deadline; drain, update, then draw at most once.
- `frame_pacer` - draw at once after input, cap background redraws at 16 ms.
- `view::*` - pure ratatui widgets that read `&AppState` (task list, artifact viewer, comment pane, status line, command line).
- `graphics::kitty` - upload rasters by content-hash id, emit Unicode placeholder cells into the buffer, splice upload and delete bytes inside the synchronized frame.
- `executor` - runs core `Effect`s on tokio and sends results back as `Event`s.
- `config` - lenient TOML config with diagnostics.
- `prof` - opt-in key-to-frame and scroll-frame timing.

## Where herdr's choices would break our budgets

1. **Capability probe timeout of 250 ms** (`src/client/terminal_setup.rs:153`). A terminal that does not answer DA1 (some multiplexer or SSH setups) would push cold start past 150 ms. Use about 50 ms, or draw the first frame before graphics capability is known.
2. **Synchronous stdout write of the whole frame, including inline image uploads, on the loop thread** (`src/client/state.rs:549-592`). A multi-megabyte base64 upload inside a scroll frame would break the 8 ms budget. Upload rasters in frames of their own, or by temp file. A scroll frame should only move placeholder cells, which Unicode placeholders give us.
3. **No queue drain before render** (`src/client/mod.rs:924-932`, one compose per event). This is safe in herdr only because the server paces frames. Copied into a client fed directly by Electric bursts, it would draw N frames per burst and fall behind keypresses.
4. **Resize detection by 100 ms polling** (`src/client/terminal_geometry.rs:180`). Resize is not one of our budgets, but resizes would lag visibly. crossterm's `Event::Resize` from `EventStream` is immediate.
5. **Server round trip for copy-mode word motions** (`request_copy_motion`). The equivalent for us, asking the API for motion targets, would break the 16 ms keypress budget. All vim motions must resolve against local core state.

## Not checked

- I did not build or run herdr. The build needs Zig 0.16 for libghostty-vt, so I measured none of its frame times.
- I did not check whether crossterm's parser drops or misparses kitty graphics APC replies when `q=2` is not used. Verify this in the graphics spike.
