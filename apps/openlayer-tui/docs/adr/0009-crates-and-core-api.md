# 0009. Four crates, and a core that is one synchronous state machine

- **Status:** accepted (gate 2).
- **Revises:** prototype ADR-05 (the core crate is kept, the shell is disposable) and ADR-06 (one workspace, a generated client, a drift check).
- **Arena:** three runners designed the five slice A components together. The base is candidate 3, with grafts from candidates 1 and 2. A judge from a different model family scored the designs and recommended candidate 1 (see "Why not the judge's pick"). The full designs and type sketches are in `/tmp/arena-tui-slice-a/candidate-{1,2,3}`.

## Decision

| Crate | Path | Holds | May depend on |
|---|---|---|---|
| `openlayer-client` | `packages/openlayer-client-rs` | the core: sync engine, session follow, write ledger, auth, environment, the carried pure rules, the generated API as a private module | reqwest, tokio, the codegen output. No terminal crate, no render crate |
| `openlayer-render` | `packages/openlayer-render-rs` | the prototype's render stack (Blitz, vello, merman, resvg), moved as is, with a typed error | slice B's shell only |
| `openlayer-tui-app` | `apps/openlayer-tui/app` | `App`, `Msg`, `update`, `focus_of`, the layers and key tables | `openlayer-client` only. No tokio, no terminal crate |
| `openlayer-tui` | `apps/openlayer-tui` | `main`, the event loop, the terminal module, ratatui views, timing | all of the above |

The core exposes two things. `Client` is a pure, synchronous state machine that the app embeds in its state. `Driver` is the I/O edge that runs what the client asks for. The client never does I/O. It queues opaque `Cmd`s, and the loop is the only code that moves them to the driver. Driver results come back as opaque `Input`s through `Client::apply`.

```rust
let environment = Environment::resolve(choice, &cwd)?;          // no network
let saved = SessionFile::of(&environment).load();                // one small file
let mut app = App::new(Client::new(environment.clone(), saved, focus), screen);
terminal.draw(|frame| view::draw(frame, &app))?;                 // first frame
let (mut driver, mut inbox) = Driver::new(&environment);          // no I/O yet
loop {
    for cmd in app.client.drain_cmds() { driver.run(cmd); }
    let input = inbox.recv().await?;
    app.update(Msg::Core(input), Instant::now());                 // calls client.apply, then client.focus
    terminal.draw(|frame| view::draw(frame, &app))?;
}
```

Every core module is private behind the facade in `lib.rs`. Shapes, routes, txids, Electric messages, generated API types and stream values are `pub(crate)`. The carried pure modules (board, commands, models, auto_advance, launch, fork, document, feedback) are reachable only through a `parity` feature that the goldens enable and the shell does not. A `fixtures` feature lets the shell's insta tests feed synthetic deltas through the real store. Ids that name a write target or a route are UUID newtypes.

The client's internals are split by journey. Each journey owns its tables, its write kinds and its focus variant, and the facade only dispatches. Slice B adds an artifacts module and new variants of the closed `Route`, `WriteKind` and `Focus` enums. The exhaustive matches show the next contributor every place a new journey must be handled.

Boundaries are checks, not conventions:

- `cargo deny` bans terminal crates under the core and the app crate, and bans `openlayer-render` from the slice A binary.
- `scripts/check-no-terminal-deps.sh` also fails if `openlayer-tui-app` depends on tokio.
- `clippy.toml` sets `disallowed-macros = serde_json::json` in the core, so request bodies use generated types.
- Errors are one typed enum per boundary (`SyncFault`, `StopCause`, `LiveFault`, `ApiError`, `SessionFileError`, `EnvError`, `DecodeError`). The shell maps them to copy in one module. No error is a string.

## Why

The prototype's defects came from state with several owners: watch channels of whole snapshots, a fold task, an executor with its own followed session, and app fields. A synchronous core state machine has one owner, the app state, and tests need no runtime. The app crate split, taken from candidates 1 and 2, makes update purity a build error rather than a review point. Moving render out keeps Blitz and vello out of the binary that must cold start in 150 ms.

## Why not the judge's pick

The judge preferred candidate 1, a core-side actor that publishes ready views, because its per-item fold is O(changed rows) where candidate 3's fold is O(turn). The measured evidence says the per-turn cost fits the budgets. The prototype refolded the whole transcript on every change, and on a production p90 session (1,523 events) it measured live text to frame at p95 3.3 ms and key to frame at p99 4.7 ms (prototype ADR-44). Candidate 1's per-item fold is a rewrite of the golden-checked fold, which is a parity risk, and its actors share the UI's current-thread runtime, so its isolation is not real. A session readable fixture with one 1,500-event turn guards the worst case ([0005](0005-budgets.md)). If it fails, turns split at assistant message boundaries.

## Rejected

- Candidate 1: a core actor per session publishing `Arc<SessionView>` over channels. Every frame crosses a channel, tests need tokio, and a second state owner returns.
- Candidate 2: sans-IO views owned by the app, with write state inside each view. Leaving a session dropped a retrying send, and the quit guard could not see it.
- A shell-composed engine (`follow(route) -> Stream<Delta>` plus helpers). The shell would learn which shape confirms which write, the knowledge whose spread caused the prototype's wrong-session writes.

## Answered

- **The one-turn fixture failed once, and the fold was not the cause.** On CI macOS, `main` at `584c367` measured an 860 ms max against the 500 ms budget. Phase timing put the fold at about 1.5 ms per load chunk. The cost was the shell's turn cache, which wrapped every item of a turn to show any one of them, on every load chunk. `f541509` wraps only the items a frame shows, and the one-turn median fell from 93 ms to 38 ms on the Mac that measured it. Splitting turns at assistant message boundaries would not have helped. Look at the shell's draw before the fold when this fixture fails.
