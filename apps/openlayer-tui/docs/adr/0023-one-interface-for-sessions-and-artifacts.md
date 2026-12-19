# 0023. One interface for sessions and artifacts, and a modal message box

- **Status:** accepted by the owner, who chose each behavior below before it was built.
- **Builds on:** [0012](0012-app-loop-and-keys.md). Each layer still has one table, and no key falls through to another.
- **Revises:** [0019](0019-review-journey-product-rules.md) ("No automatic open"), [0021](0021-comments-column-and-width.md) (`f` for the artifact only), and [0022](0022-line-numbers-search-and-outline.md) (`/` searches the artifact from every side, and `n` outside it denies nothing during a search).

## Decision

**Two sides**

- **Both sides have a title.** The sessions' side is named "Sessions" or the session's title, which leaves the header. The side with the keys has its title in reverse video and the cursor's bar, so it reads without color too.
- **The artifact list opens by itself** once the task has an artifact, and never takes the keys. `q` closes it for the session, or the task's screen, until the TUI ends. No artifact opens by itself.
- **`/` searches the side with the keys**, and `n`, `N`, and `Esc` mean the same on each. `n` denies a tool call only while no search is on.
- **A transcript search reads what an item shows once expanded** and opens the item a match is in. The app counts matches in the item's text, and the view finds the same match in the wrapped rows, because only the view knows the rows.
- **`ctrl-f` and its kin scroll the transcript by rows.** The view reports which items the last frame showed and where, and the update moves one of them to its known place on the next screen.
- **`f` fills the screen with the side that has the keys.**

**The message box**

- **One editor for the message and the comment**, `openlayer_tui_app::editor`: pure, with the cursor, the modes, the register, and undo. It takes actions, so the keys stay in the tables. Neovim checks it: `bun run check:tui-vim-parity` replays the same keys through both.
- **`Esc` ends insert mode and `q` leaves the box.** A second `Esc` does nothing, because vim users press it out of habit and the transcript's keys act on the agent. `Enter` sends from insert and normal mode. Since a second `q` leaves the session or the artifact, its draft is kept for the run.
- **shift+enter is the new line.** The TUI turns on the terminal's reporting of modified keys. Where the terminal cannot tell it from enter, `ctrl-j` is the new line, and inside tmux the TUI names the lines to add after it exits.
- **The clipboard is the register**, as with Neovim's `unnamedplus`. Where it cannot be read, as over SSH, the box's own last text is put.
- **`ctrl-g` lends the terminal to `$VISUAL` or `$EDITOR`.** The session goes on streaming into the state, and the next frame shows it.

## Why

The owner reviews artifacts beside the session that writes them, and each side had its own keys and its own idea of where the cursor was. The session list even kept its bar while the artifacts had the keys. The composer could only add and delete at its end, so a long prompt was written elsewhere and pasted.

## Rejected

- **Opening the latest artifact by itself.** It loads a document nobody asked for, and a newer one would have to replace what is being read.
- **`n` that always denies.** Sessions and artifacts would search with different keys, and the habit of one side would deny a tool call on the other.
- **Leaving the box with a second `Esc`.** It drops a vim user into keys that interrupt the agent.
- **`ctrl-j` everywhere.** The owner wants one new-line key wherever the terminal allows it.
- **An editor crate.** The ones for ratatui depend on a terminal crate, which the app crate must not, and own their keys, which the tables must.
- **Opening the turns a compaction folded.** It is a view of its own. A search that matches only there says so.
