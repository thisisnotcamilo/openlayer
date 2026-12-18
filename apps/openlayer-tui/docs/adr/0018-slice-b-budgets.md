# 0018. How the slice B budgets are measured, and memory across two processes

- **Status:** proposed (slice B gate 2).
- **Builds on:** [0005](0005-budgets.md), whose numbers stay. This decides what each slice B check measures, and revises what the memory budget counts.

## Decision

Every slice B budget gets a timing kind in `timing.rs` and a case in `e2e/budgets/run.ts`, which drives the shipped release binary on a pseudo-terminal against the replay server. The replay server gains the artifacts and comments routes, serves body URLs itself, and loads a synthetic corpus committed to the repo: a large markdown document with threads, Mermaid diagrams, tall mockups, and screenshots. The pty driver answers kitty's queries and placement checks and swallows image data, so the graphics path runs in CI with no terminal.

| Budget | From | To | Runs |
|---|---|---|---|
| Open artifact 500 ms | the key read that opens an artifact | the first frame whose pane has a layout and draws its text; rasters excluded | CI, Linux and macOS |
| Scroll frame 8 ms | a motion key read in `Document`, visible rasters resident | its frame | CI |
| First Mermaid raster 100 ms | the frame whose demand first holds the embed, worker warm | the first frame that places all its visible slices | CI |
| First mockup raster 300 ms | the same, for a page's first slice | its first visible slice placed | CI |
| Cached raster 16 ms | a key that brings back a slice shown before | the frame that places it, gated apart for a raster the terminal still held and for one the cache sent again | CI: `gg` and `G` across the document, mockups opened again, then the document's diagrams after the mockups pushed them out of the terminal |
| Binary 60 MB | the stripped release binary | its size | CI, both targets |
| Memory 400 MB | a scripted review of the corpus plus the p90 session, images open | the TUI's peak RSS plus the worker's peak RSS | CI, both targets |

**Memory counts both processes.** With the renderers in a worker ([0015](0015-render-worker-and-pixel-demand.md)), slice A's check of one process's peak would not see render memory. The check sums the TUI's and the worker's peaks, through `RUSAGE_CHILDREN` once the worker exits at quit or by sampling both process ids. A sum of peaks is conservative. If it fails, the levers are the compressed cache size, one render thread, and recycling the worker per page.

**Warm samples, enough of them.** The worker is prewarmed before a raster sample starts, as users get it, since the worker starts with the screen. Warmups are discarded as in slice A. Each raster budget takes at least 20 samples and gates on p95, because the one-turn failure on `main` showed the macOS runner's long tail. Cold start and slice A's checks are unchanged and now run with the render stack linked.

**A page slice sent again is measured, not gated.** The terminal keeps 48 MB of rasters shown lately, so a return to them sends nothing. An older one costs its bytes over the terminal's read speed, then the terminal's decode of 10 MB of pixels. In Rex on a Mac that was 11 and 18 ms for the two corpus mockups and 98 ms for a page with a photo. The gate covers diagrams sent again.

**What CI does not see.** The terminal's own decode and draw of an image, and SSH bandwidth. Gate 3's drive-tui recording in Rex and in tmux over SSH records both, without gating.

## Why

ADR 0005 asks for a check that fails. A local-only raster check would not run often enough to catch a regression. The faked terminal measures exactly what the TUI and the worker control: rendering, compression, the pipe, and the upload pump. The memory budget protects the machine while a review is open, and the machine pays for both processes.

## Rejected

- **Raster budgets local only.** They would rot between gates.
- **A separate worker budget, or none.** Render memory could grow with no check failing, which is how the prototype reached 747 MB with every raster kept (prototype ADR-18).
