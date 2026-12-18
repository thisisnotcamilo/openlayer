# 0020. A page slice sent again has its own budget, 150 ms

- **Status:** accepted by the owner at slice B gate 3.
- **Revises:** [0018](0018-slice-b-budgets.md), which measured this case and did not gate it. Its 16 ms cached raster budget stays for rasters the terminal still holds and for diagrams sent again.

## Decision

| Budget | From | To | Runs |
|---|---|---|---|
| Page slice sent again 150 ms, p95 | the key that brings back a mockup or photo page the terminal dropped | the frame that places its visible slices | CI: each mockup opened again after the other rasters pushed it out of the terminal |

The terminal keeps 48 MB of rasters shown lately ([0015](0015-render-worker-and-pixel-demand.md)), so a return to one of them sends nothing. An older page slice is sent again from the compressed cache, with no render.

A sample counts only when all three slices that an opened mockup wants were sent. The terminal may drop the slices ahead and keep the one on screen, and that return is a held raster, not this case.

## Why

**The cost is bytes, not work the TUI can skip.** A return costs the slice's bytes over the terminal's read speed, then the terminal's decode of 10 MB of pixels. In Rex on devstack that was 11 and 18 ms for the two corpus mockups and 98 ms for a page with a photo. A 16 ms budget would fail on the content of the page, and 150 ms leaves room above the slowest page measured.

**What the check sees.** The harness's fake terminal reads the bytes and decodes nothing while the clock runs, so the check measures the TUI's side: the cache, the upload pump, and the pipe. It fails when the upload pump slows down several times over, or when nothing was sent. It does not catch a return that renders the page again: the corpus mockups render in about 50 ms, under the budget. The terminal's decode stays in the Rex recording.

## Rejected

- **Keep it measured, not gated.** A budget needs a check that fails ([0005](0005-budgets.md)).
- **Raise the cached raster budget to 150 ms.** A held raster or a diagram could then become many times slower with no check failing.
