# 0021. Comments in a column, and one rule for the screen's width

- **Status:** accepted by the owner after slice B's recording.
- **Revises:** [0016](0016-artifact-review-model.md), which put the comments in a pane under the document, and [0019](0019-review-journey-product-rules.md), which split the screen on its width alone.
- **Carries over:** prototype ADR-24's comments pane, ADR-25's tables and links, ADR-47, and ADR-57.

## Decision

- **The comments are a column** at the artifact pane's right edge: a one-column rule and 36 columns. Each thread sits under the heading of the section it starts in, and threads whose text is gone come last under "Outdated". The groups are runs of the core's one projection, so the column never sorts. `t` shows and hides it and the choice holds for the run. An artifact without threads gives it no room.
- **The document keeps 60 columns of text.** When a split screen with the column would leave fewer, the pane fills the screen while the comments show. `Tab` swaps to the conversation, which fills the screen as it does below 120 columns. Hiding the comments splits the screen again. With today's margin the split and the column share a screen from 205 columns.
- **`f` shows the artifact full screen** until `f` again or the pane closes. Where the screen cannot split, `f` says so and changes nothing. In the comments column `f` stays the filter.
- **One geometry answers all of it.** `App::pane_geometry()` is pure, and the update and the view both read it.
- **The margin is six columns:** the cursor bar, the thread mark, three for line numbers, and one always blank. A thread marks its first row with a dot and every row to its last block with a bar. Threads that overlap share the bar. An outdated thread keeps its hollow mark and has no bar.
- **Wide rows scroll sideways.** Table rows and code lines stay one row each, cut with `›`, and `zl` and `zh` move them half a screen. A table row is one cursor stop, and a comment on it covers all its cells.
- **Images read at the text's size.** A cell counts as about 16 CSS px tall whatever pixels the terminal reports, so a page is as wide in CSS px on a Retina screen as on another. The cell size is read again on every resize, because Rex reports 8x16 until its app shows the pane and 17x33 after.

## Not built yet

Slice B's gate 1 approved three prototype decisions as carried over. The rebuild left them out and no ADR recorded it. [0022](0022-line-numbers-search-and-outline.md) builds them:

- Line numbers (prototype ADR-53). The margin already holds their three columns, so the text will not move. A document with more than 999 lines needs a fourth.
- The outline (prototype ADR-24).
- Search in the document.

## Why

The pane under the document took 40% of its rows and cut each comment to one line, while most of its width stayed empty. A column shows whole comments beside the text they are about. The owner set 60 columns as the least a document keeps.

## Rejected

- **Keep the split and let the document shrink.** At 160 columns it would have 37 columns of text.
- **Remember `f` where the screen cannot split.** A window made wider later would open full screen for a key that seemed to do nothing.
- **A margin of three columns until the numbers arrive.** The text would move twice.
