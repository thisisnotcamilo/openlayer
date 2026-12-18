# 0015. The render stack runs in a worker process, driven by a derived pixel demand

- **Status:** proposed (slice B gate 2).
- **Revises:** [0009](0009-crates-and-core-api.md), which kept the render stack out of the binary, and [0012](0012-app-loop-and-keys.md), which gains a second derived output and a wake source.
- **Replaces:** prototype ADR-09 (kitty transport through ratatui-image), ADR-30 (bands and tiles), and ADR-31 (raster cache in the TUI process).
- **Arena:** three runners designed slice B's two architect components together (`/tmp/arena-tui-slice-b/candidate-{1,2,3}`), and a judge from another model family scored them. All three reached the same shape on their own. The base is candidate 1, which the judge also chose, with grafts from candidates 2 and 3.

## Decision

**One binary, two processes.** The `openlayer-tui` binary links `openlayer-render`. Started as `openlayer-tui render-worker`, it branches before reading arguments, the session file, or the terminal, and runs the render pool on framed pipes. The TUI process never runs a renderer. The worker starts when a task or session screen first shows, after the first frame, at lowered CPU priority. It exits after 60 s with nothing demanded. Without kitty graphics no worker starts, and every embed takes its text fallback.

**The protocol has no terminal in it.** `openlayer_render::protocol` speaks CSS px and device px. A job is a picture (Mermaid, SVG, an image), a page measure, or a page slice, plus `Retain` to drop queued jobs no longer wanted. The worker greets with `Hello { protocol }`, so a binary replaced on disk while the TUI runs is refused rather than misread. Replies carry rasters as zlib RGBA cut into 64-row slices, the payload kitty's `o=z` takes as is. `BAND_ROWS`, `row_height_css`, and kitty's 297-row limit leave the render crate. `RenderService` is `pub(crate)` behind a `bench` feature, so no code in the TUI process can render in process.

**Pixels are a derived demand, like focus.** After every update the loop calls `pixels.want(&app.pixel_demand())`. The app crate states which embeds it shows and at what urgency, as `EmbedKey`s, and receives only `Msg::EmbedSized { key, size }`, the rows an embed takes or its text fallback. The binary's `Pixels` is the only owner of jobs, compressed slices, kitty image ids, uploads, residency, and faults. It reconciles idempotently: it requests what is missing, retains what is still wanted, and deletes slices not shown lately. The app crate cannot name a kitty id, because ids live in the binary crate.

**One slice mechanism.** Every raster is a stack of 64-row slices, each its own kitty image. That one rule replaces the prototype's 297-row tiles and its HTML bands, so pages, tall images, and diagrams are placed, evicted, and re-sent the same way.

**The transport is owned code.** `pixels/kitty.rs` writes the transmission from the worker's compressed bytes, base64 per 4 KB chunk at pump time, and the placeholder cells (U+10EEEE, row and column diacritics, the id in the 24-bit foreground). Uploads are pumped between frames under a byte budget. ratatui-image and its release-candidate pin leave the build. The 11 byte-stream tests of the imported `graphics/mod.rs` become this module's goldens and are re-pinned to its bytes.

**Caches and memory.** The TUI keeps each slice's compressed bytes in a 48 MB LRU, so a re-show or an `ENOENT` re-uploads without a render. The worker keeps laid-out pages for their slices and nothing across restarts. The terminal keeps what is on screen or near it, plus 48 MB of pixels shown lately, least recently shown first out, so scrolling back or opening an artifact again sends nothing.

**Failure and retry are typed.** `RenderFault::retries()` states the policy. An input fault (unreadable image, invalid SVG or Mermaid, too large) is kept for that content key in a 256-entry table and never retried. A new artifact version is a new key, and `:reload` clears it. A panic retries once. A timeout (5 s for a picture, 10 s for a page slice) kills the worker, fails that job, and lets the next `want` ask again for what is still demanded. A worker that cannot start backs off from 0.5 s to 30 s while embeds show their text fallback.

**The loop.** ADR 0012's loop gains `pixels.next()` as a wake source between core inputs and the deadline, `pixels.pump` between frames, and `pixels.intercept` before keys are translated, because kitty replies arrive as key events. Update stays pure.

**The boundary check.** `check-no-terminal-deps.sh` stops banning the link. It now fails if any TUI source names anything in `openlayer_render` but `protocol` and `worker::serve`, and if the core or the app crate links the render stack.

## Why

**The link is measured, not guessed.** A spike linked the whole render stack behind a `--render-worker` branch that renders for real. On this Mac, release build:

| | Without render | With render |
|---|---|---|
| Shipped binary (stripped) | 7.5 MB | 36.3 MB |
| Exec to exit, medians of 200, two orders | 4.49, 4.42 ms | 5.23, 5.18 ms |
| Cold start harness, spawn to frame, low-load medians | 31.6, 31.0 ms | 31.5, 30.9 ms |
| `main()` to first frame, median | 0.8 to 0.9 ms | 0.8 to 0.9 ms |

The link adds about 0.7 ms before `main()`, which is dyld loading Foundation, libobjc, and CoreText (inferred). The cold start harness cannot see it. The binary leaves 24 MB under the 60 MB budget. Linux was not measured.

**A process, not threads.** The render engine is a Blitz beta, and agent-written HTML is untrusted input to it. In a worker, an abort or stack overflow ends the worker, not the TUI with its unconfirmed writes and the terminal in raw mode. A hung layout is ended by killing the worker, where in process it holds a pool thread for the rest of the run. Freed render memory returns to the OS when the worker exits, instead of depending on the allocator.

**Start early, because the first raster is the cost.** The spike measured a warm first Mermaid render at 18 to 20 ms in the worker and 26.5 ms from spawn. On a purged file cache it measured 670 ms, mostly fonts and render code paging in. Starting the worker with the screen hides that behind reading.

**Defects this closes** (the slice B triage's list): string render failures cached forever, a thread per image, images never forgotten, a release candidate's internal detail, transport state in app state, terminal concepts in the render request, and the render stack's weight on cold start or a key press.

## Rejected

- **The pool in the TUI process, started after the first frame.** It has no protocol, but it cannot survive a crash or a hang, and render memory would count in the TUI for the whole run.
- **A separate worker binary.** The measurement removed its reason. It stays the fallback if Linux measures differently, with the same protocol.
- **Keeping ratatui-image.** A release-candidate pin, an in-frame transmission, and two image copies per band.
- **The worker starting only when the pane first shows.** It saves memory for sessions that never open an artifact, but the first raster would pay the cold page-in. The idle exit returns that memory anyway.

## Open

- Linux cold start and binary size with the link. The CI budget jobs measure both on their first run.
- Compression ratios for mockup slices (guessed at 20 to 50 times) and the worker's peak memory. The memory check in [0018](0018-slice-b-budgets.md) measures both.
