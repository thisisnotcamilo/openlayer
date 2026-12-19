# 0022. Line numbers, search, and the outline

- **Status:** accepted by the owner, who saw the outline and number defaults on real screens.
- **Builds on:** [0012](0012-app-loop-and-keys.md) and [0021](0021-comments-column-and-width.md), which listed these three as approved and not built.
- **Carries over:** prototype ADR-53, ADR-24's outline, and ADR-59's key rules. Revises ADR-53's number column and the prototype's search, which had no `n` and no highlight.

## Decision

**Line numbers**

- **A number counts the stops of `j` and `k`**, in the artifact and the transcript. Hybrid is on at start. `:set nu`, `rnu`, and their `no` and `!` forms hold for the run. `{count}G`, `{count}gg`, and `:{number}` go to a stop. `5j` passes a block taller than the screen in one step; a bare `j` still scrolls through it.
- **The transcript's stops are the rows on screen.** The turns before a compaction are one stop, and so are the live text and the unconfirmed sends together, below the last saved item. Queued messages follow.
- **In the artifact the numbers use 0021's three columns.** Each digit past 999 blocks adds one. The margin counts blocks, not lines, because lines are known only after the layout that needs the margin. `nonu nornu` leaves the columns blank, so `:set` never moves the text or renders a diagram at another width.
- **In the transcript they sit between the bar and the blank column** and move the text three columns. `nonu nornu` gives those back.

**Search**

- **`/` searches the artifact's text as the reader sees it**, ignoring case: no markdown syntax, no link addresses, and a line break reads as a space. `Enter` starts below the cursor's line. `n` and `N` go from match to match, take counts, and wrap with a notice. `Esc` clears.
- **`/` searches the open artifact from every side**: the document, a selection in it, the outline, the comments, the artifact list, the transcript, the session list, and the key help over any of them. `/` was bound only in the document, so on another side the letters after it ran as keys: with a tool call waiting, `/yaml` in the transcript approved it and `/notes` denied it, `/retry` in the comments resolved a thread, and `/cookie` on a selection posted a comment.
- **The prompt is an overlay, like the command line**, so it stores no side to go back to. `Esc` uncovers the side `/` was pressed on, with its cursor. `Enter` moves the keys to the document, and they stay there without a match too, for the next `/`. `App::side()` puts the artifact on view while a search of it is typed, which a screen too narrow to split needs.
- **The prompt opens even where there is nothing to search**: with no artifact open, on a page or an image, or before the text has loaded. `Enter` says why, and nothing moved.
- **`n` denies nothing while a search is on.** Each layer has its own table, so `n` searches only while the artifact has the keys, and in the transcript and the session list it denies a tool call. Pressed on the wrong side of a split it would deny one for good, so there it only says to end the search first. `y` and `Y` are unchanged.

**Outline**

- **`o` shows 24 columns of headings and a rule** at the left of the document, for the run. `go` gives it the keys, and a hidden outline shows only while it has them. `Enter` puts the heading at the top of the screen, or as near as the document's end allows.
- **The document keeps 60 columns, as in 0021.** The outline splits the screen from 181 columns, and the outline and the comments together from 255. Below that the pane fills the screen while they show.
- **The outline hides first.** A full screen under 128 columns has no room for both, so the comments show and `o` says why. The column that has the keys always shows. Either one alone shows at any width.

## Rejected

- **Numbering the items a compaction folded.** `j` would move with nothing moving on screen, which ADR-53's amendment removed from tables.
- **`n` by line instead of by match.** A code block is one line, and a match deep in it would be skipped.
- **Letting the document shrink under 60 columns for `go`.** The width rule would then have an exception to learn.
- **Dropping what is typed after a `/` that has nothing to search.** The terminal does not say where a search ends and the next key begins, so the app would have to guess when letters are keys again. A prompt shows where the text goes, and `Enter` or `Esc` ends it.
- **A `/` that only says why it cannot search.** The notice does not stop the next letter from running.
- **`n` searching from either side**, or a question before every denial. The first breaks the rule that keys belong to the side with the cursor, the second slows every denial that is meant.
- **The prototype's split, which never hid the session by itself.** With both columns at 160 columns it left the document about 12.
