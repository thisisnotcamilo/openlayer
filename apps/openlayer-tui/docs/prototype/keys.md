# openlayer-tui keys

Vim-style modal keys (ADR-15). The source of truth is `src/keymap.rs`; a test there fails when a bound key is missing from this page, or a key on this page is not bound.

A count typed before a motion repeats it: `3j` moves down three rows. A leading `0` is not a count. A sequence that matches no binding is dropped, along with its count.

## Key rules

1. Movement, modes, `q`, and `Esc` follow vim. `q` closes this view or goes back one level, and never quits; `:q` and `ctrl-c` quit. `Esc` cancels a prompt, a mode, a selection, or a form, and never otherwise navigates.
2. Lowercase letters act on the item under the cursor and stay local: `c`, `a`, `x`, `r`, `dd`, `y`, `n`.
3. Capitals change the session or talk to the agent: `S`, `Q`, `X`, `F`, `Y`, `M`.
4. `g` and a letter move the keys somewhere: `gh`, `go`, `gc`, `ga`.
5. Rare, cascading, or irreversible actions are `:` commands only: `:archive`, `:rename`, `:bypass`, `:fork!`.
6. One key per action: `ctrl-n` is the only "new".
7. A single letter may show or hide a pane beside the document: `o` the outline, `C` the comments.

Only deleting a comment, archiving, and `:bypass` ask `y/n` first. Everything else acts at once and says what it did in the bottom line.

## Panes

The screen is Session | Artifact (ADR-34). At 120 columns and wider both panes show side by side; below, one pane shows at a time (ADR-35). These keys work in normal mode in either pane, except on the auto-advance line, where only that line's keys work.

| Keys | Action |
|---|---|
| `tab` | Move the keys to the other pane; below 120 columns, show it |
| `gh` | Show Home, the board of tasks (ADR-50) |
| `f` | Show the focused pane full screen, or split again; `tab` swaps which pane fills it. `--full session` or `--full artifact` starts that way (ADR-57) |
| `ctrl-p` | Open the picker to switch session or start one |
| `y` | Approve the tool call under the session cursor, or else the oldest one waiting in the followed session; on the session list, the oldest one waiting in the session under the cursor. The bar above the composer shows what it is (ADR-40). When nothing is loaded but a session of the task needs approval, it says to open that session |
| `n` | Deny the tool call under the session cursor, or else the oldest one waiting; on the session list, in the session under the cursor |
| `Y` | Approve every tool call waiting now in the followed session, or on the session list in the session under the cursor; calls asked after this still wait (ADR-45) |
| `?` | Show the keys for where you are |
| `:` | Command mode |
| `ctrl-c` | Quit; asks once while a sent message waits to be confirmed |

## Home

Home shows the user's tasks as a board, a list, or drafts (ADR-50, ADR-54). The TUI starts on it when no task is named and the directory holds none; `gh` goes to it from a task and back. `:archive` and `:rename` act on the task under the cursor (see Commands).

| Keys | Action |
|---|---|
| `h`, `l`, `Left`, `Right`, with counts | Previous or next board column; below 120 columns the window of columns follows, with the hidden count at each edge |
| `j`, `k`, `Down`, `Up`, `gg`, `G`, with counts | Move between the column's cards, the list's rows, or the drafts |
| `ctrl-d`, `ctrl-u` | Half a screen down or up |
| `ctrl-f`, `PageDown`, `ctrl-b`, `PageUp` | A screen down or up |
| `Enter` | Open the task on its session and artifact screen; on a draft, open the launch form with its prompt and directory, which launches it |
| `tab` | Board, then list, then drafts |
| `/` | Filter by name as you type; `Enter` keeps it, `Esc` clears it |
| `Esc` | Clear the filter |
| `o` | Whose tasks: everyone, mine, or chosen people (see Owner list) |
| `ctrl-n` | Launch a new task |
| `gh`, `q` | Back to the open task |
| `:` | Command mode |
| `?` | Show these keys |
| `ctrl-c` | Quit |

## Owner list

`o` on Home lists everyone, mine, and each member.

| Keys | Action |
|---|---|
| `j`, `k`, `Down`, `Up`, `gg`, `G`, `ctrl-d`, `ctrl-u`, `ctrl-f`, `ctrl-b`, `PageDown`, `PageUp` | Move between rows |
| `space` | Choose the row: everyone or mine replaces the choice, a person is added or removed |
| `Enter` | Choose everyone or mine and close; on a person, close |
| `Esc` | Close |
| `?` | Show these keys |
| `ctrl-c` | Quit |

## Session list

A task opens on its sessions, most recently active first, with the cursor on the first; archived sessions come last (ADR-58). The auto-advance line above the list shows each phase handoff the task offers, `●` on and `○` off. `:archive` and `:rename` act on the session under the cursor (see Commands).

| Keys | Action |
|---|---|
| `j`, `k`, `Down`, `Up`, `gg`, `G`, with counts | Move between sessions |
| `ctrl-d`, `ctrl-u` | Half a screen down or up |
| `ctrl-f`, `PageDown`, `ctrl-b`, `PageUp` | A screen down or up |
| `Enter` | Open the session |
| `ga` | Move the keys onto the auto-advance line |
| `ctrl-n` | The launch form for a new session on the task |
| `q` | Nothing; the status line shows `:q to quit` |

## Auto-advance line

| Keys | Action |
|---|---|
| `h`, `l`, `Left`, `Right`, with counts | The previous or next step |
| `space` | Turn the step on or off. The owner changes the task's; anyone else changes their own |
| `ga`, `q`, `Esc` | Back to the session list |
| `?` | Show these keys |
| `ctrl-c` | Quit |

## Session transcript

The session pane in normal mode, showing a session, the launch form, or nothing yet.

| Keys | Action |
|---|---|
| `j`, `k`, `Down`, `Up`, `gg`, `G`, with counts | Move between transcript items and queued messages; `{count}G` and `{count}gg` go to the item with that line number. On the last row the cursor follows new items; elsewhere a line above the composer counts the items below until the cursor reaches the last row |
| `ctrl-d`, `ctrl-u` | Half a screen down or up |
| `ctrl-f`, `PageDown`, `ctrl-b`, `PageUp` | A screen down or up |
| `i` | Write in the composer; in the launch form, edit the form |
| `Enter` | On a tool call or thinking block, expand or collapse it; on a call that wrote an artifact, also open it in the artifact pane; on a queued message, edit it in the composer; in the launch form, edit the form |
| `S` | Send the composer's text and move the cursor to the last row; on a queued message, send it now |
| `Q` | Queue the composer's text and move the cursor to the last row |
| `X` | Interrupt the agent's turn |
| `F` | On a message you sent, other than the first, write a fork: the composer holds the message and its border names it; `Enter` forks the session there with your text and opens the fork, `Esc` drops it (ADR-52) |
| `dd` | Remove the queued message under the cursor, at once |
| `M` | Choose the session's model and effort (see below) |
| `ctrl-n` | The launch form for a new session on the task |
| `q` | Back to the task's session list, the cursor on this session (ADR-58); from a new session's launch form, back to the list |
| `Esc` | From a new session's launch form, back to the list, as `q`; on a transcript, nothing, so pressing it out of habit stays in the session |

The bar above the composer shows the model and effort on the left, and the session's own auto-advance step and how full its context window is on the right: green below 60%, yellow from 60%, red with `!` from 90%. Once the context passes the web's warning size, the hint line says so.

## Model and effort

`M` opens a list of the models the session's host offers, beside the highlighted model's effort levels. Sessions of agents the daemon does not run, and a session that is stopping, cannot change model here.

| Keys | Action |
|---|---|
| `j`, `k`, `Down`, `Up` | Next or previous model, or level |
| `tab` | Move between the models and the levels |
| `h`, `Left` | Move to the models |
| `l`, `Right` | Move to the levels |
| `Enter` | Save the model and level in one change; a level the new model lacks is cleared, as is fast mode |
| `Esc`, `q`, `ctrl-c` | Close without saving |

## Composer (insert mode)

| Keys | Action |
|---|---|
| Any character | Type it; a paste keeps its line breaks |
| `alt-Enter`, `ctrl-j` | New line |
| `Backspace` | Delete the last character |
| `ctrl-u` | Delete back to the start of the line |
| `Enter` | Send, then back to normal mode with the composer empty, so `y` and `n` answer approvals; `i` writes again |
| `Esc` | Back to normal mode, keeping the draft; when editing a queued message, drop the edit |
| `ctrl-c` | As `Esc` |

## Slash command list

Typing `/` at the start of the composer or the launch prompt, or after a space, lists the skills and commands the session's host reported for its directory, then openlayer's own (ADR-48). The typed word filters it: `research` finds `/rpi:create-research`. A picked `/rpi:` or `/hl:` skill is sent as "use the ... skill", as the web sends it.

| Keys | Action |
|---|---|
| `Down`, `Up` | Next or previous command |
| `Enter` | Insert the command and a space; nothing is sent |
| `tab` | In the launch prompt, insert the command, as `Enter` |
| `Esc` | Close the list and keep the text; typing opens it again |

## Picker

| Keys | Action |
|---|---|
| Any character | Filter: rows whose label holds the typed characters in order. A row shows the session's number, status, last activity, agent, and title; the task is in the border |
| `ctrl-u` | Clear the filter |
| `Down`, `Up` | Next or previous row |
| `Enter` | Open the session, or the launch form for a new session or task |
| `ctrl-n` | The launch form for a new session on the open task |
| `Esc`, `ctrl-c` | Close |

## Launch form

| Keys | Action |
|---|---|
| `tab` | Next field |
| Any character | Type in the prompt or the directory |
| `alt-Enter`, `ctrl-j` | New line in the prompt |
| `ctrl-u` | Delete back to the start of the line, so a directory can be typed anew |
| `Enter` | On the host, pick the next online host (every host when none is online); on the workflow, the next one; on a text field, go to the next field |
| `ctrl-s` | Start the task or session |
| `Esc`, `ctrl-c` | Back to normal mode; `i` or `Enter` returns to the form |

In normal mode, `Esc` or `q` leaves a new session's form for the task's session list.

## Artifact list

| Keys | Action |
|---|---|
| `j`, `k`, `Down`, `Up` | Next or previous artifact |
| `gg`, `G` | First or last artifact |
| `{count}G`, `{count}gg` | That artifact |
| `ctrl-d`, `ctrl-u` | Half a screen down or up |
| `ctrl-f`, `PageDown`, `ctrl-b`, `PageUp` | A screen down or up |
| `Enter` | Open the artifact |
| `/` | Find an artifact by name |
| `S` | Send feedback on the selected artifact; the session cursor moves to the last row |
| `Q` | Queue feedback on the selected artifact; the session cursor moves to the last row |
| `q` | Move the keys to the session pane; the list stays on screen (ADR-41) |

## Artifact viewer

| Keys | Action |
|---|---|
| `j`, `Down` | Next line; inside a line taller than the screen, scroll one row first. A line is the blocks that start on one screen row, so a table row is one line (ADR-53) |
| `k`, `Up` | Previous line; inside a tall line, scroll one row first |
| `gg`, `G` | First or last line |
| `{count}G`, `{count}gg` | The line with that number |
| `}`, `{` | Next or previous heading |
| `ctrl-d`, `ctrl-u` | Half a screen down or up |
| `ctrl-f`, `PageDown`, `ctrl-b`, `PageUp` | A screen down or up, less 2 rows of overlap |
| `]c`, `[c` | Next or previous block where a comment thread starts; stops at the last or first with a notice |
| `zl`, `zh` | Scroll tables and code half a screen right or left |
| `Enter` | Open the artifact an embed names; `q` comes back here |
| `q` | Back to the artifact this one was opened from, at the same block and scroll; from the first one, back to the list |
| `v` | Visual mode, starting at the cursor block |
| `c` | Comment on the cursor block |
| `a` | Approve the cursor block ("Looks good") |
| `x` | Mark the cursor block for deletion ("Delete this") |
| `dd` | Delete the cursor block's comment thread, after `y`; with several threads, focus the pane on them to pick one |
| `r` | Resolve the cursor block's thread; with several threads, focus the pane on them to pick one |
| `/` | Find a block by text, wrapping at the end |
| `o` | Toggle the outline pane |
| `C` | Toggle the comments pane; showing it below 100 columns is allowed |
| `go` | Focus the outline (see below) |
| `gc` | Focus the comments pane, listing every open thread (see below) |
| `S` | Send feedback on this artifact; the session cursor moves to the last row |
| `Q` | Queue feedback on this artifact; the session cursor moves to the last row |

## Back stack

`Enter` on an embed and `:open` in the viewer remember the artifact on screen, with its cursor block, scroll row, and sideways scroll. `q` returns to the most recent one exactly as it was, skipping any deleted since; with none left, it returns to the list. Opening an artifact from the list starts over (ADR-29).

## Visual mode

Selection is whole blocks, from the block where `v` was pressed to the cursor.

| Keys | Action |
|---|---|
| `j`, `k`, `Down`, `Up`, `gg`, `G`, `{`, `}`, with counts | Extend the selection |
| `ctrl-d`, `ctrl-u`, `ctrl-f`, `ctrl-b`, `PageDown`, `PageUp` | Extend the selection by half a screen or a screen |
| `c` | Comment on the selection |
| `a` | Approve the selection |
| `x` | Mark the selection for deletion |
| `Esc`, `v` | Cancel |
| `?` | Show these keys |
| `ctrl-c` | Quit |

## Focused outline and comments panes

`go` and `gc` move the keys into a pane; the status line shows `Outline` or `Comments`, and the pane's title is highlighted. A hidden pane shows while it holds the keys and hides again after. Unfocused, the outline highlights the cursor's section and the comments pane follows the cursor block.

The focused comments pane lists every comment of every open thread, replies included, in document order under its section's heading, with outdated threads last. After `dd` or `r` on a block with several threads, it lists only that block's threads.

| Keys | Outline | Comments |
|---|---|---|
| `j`, `k`, `Down`, `Up` | Next or previous heading | Next or previous comment |
| `gg`, `G` | First or last heading | First or last comment |
| `ctrl-d`, `ctrl-u`, `ctrl-f`, `ctrl-b`, `PageDown`, `PageUp` | Half a pane or a pane, less 2 | Half a pane or a pane, less 2 |
| `Enter` | Jump the document to the heading, at the top of the screen, and give the keys back | Jump the document to the thread's block, at the top of the screen, and give the keys back |
| `Esc` | Give the keys back without moving | Give the keys back without moving |
| `dd` | - | Delete the selected comment (a root deletes its replies too), after `y` |
| `r` | - | Resolve the selected comment's thread |
| `?` | Show these keys | Show these keys |
| `ctrl-c` | Quit | Quit |

## Key help

`?` lists the keys for the focused pane and its mode, read from this page (ADR-49).

| Keys | Action |
|---|---|
| `j`, `k`, `Down`, `Up` | Scroll a row |
| `ctrl-d`, `ctrl-u` | Scroll half a screen |
| `ctrl-f`, `PageDown`, `ctrl-b`, `PageUp` | Scroll a screen |
| `g`, `G` | Top or bottom |
| `tab` | Every section, or back to the keys for where you are |
| `?`, `q`, `Esc`, `ctrl-c` | Close, back to where the keys were |

## Delete confirmation

`dd` asks `Delete this comment? y/n`, or `Delete this comment and its replies? y/n` for a thread root, in the bottom line. `y` deletes; any other key cancels. Only the author can delete: on someone else's comment, `dd` says so and sends nothing. When the signed-in user is unknown, the server decides and its reason shows as a notice.

## Archive confirmation

`:archive` asks in the bottom line before it archives the task or session under the cursor, or restores an archived session. `y` archives; any other key cancels. Archiving a task archives its sessions too, a draft's are not. Only the owner can archive.

## Bypass confirmation

`:bypass` asks `Stop asking for approval in this session? y/n` in the bottom line. `y` sets the session's permissions mode to bypass and approves every tool call waiting now; any other key cancels. While the session is in bypass, the status bar shows `Bypass` after the sync state (ADR-56). `:bypass off` asks nothing (ADR-45).

## Command, search, and comment lines

| Keys | Action |
|---|---|
| Any character | Type it |
| `Backspace` | Delete the last character; on an empty `:` or `/` line, leave it |
| `ctrl-u` | Delete the whole line |
| `Enter` | Run the command, search, or save the comment |
| `Esc`, `ctrl-c` | Cancel |

## Commands

Commands ignore case: `:Archive` and `:BYPASS OFF` work.

| Command | Action |
|---|---|
| `:q`, `:quit` | Quit; asks once while a sent message waits to be confirmed |
| `:archive` | On Home, archive the task under the cursor; on the session list, archive the session under the cursor, or restore an archived one. Asks `y/n` first, and only the owner can |
| `:rename` | On Home or the session list, rename the task or session under the cursor on the bottom line; only the owner can |
| `:bypass` | Stop asking for approval in the session the pane shows, after `y`; approves every tool call waiting now. Elsewhere it says to open the session |
| `:bypass off` | Ask for approval again in the session the pane shows |
| `:open <file>`, `:e <file>` | Open an artifact in the artifact pane by file name or path suffix, from either pane or Home; below 120 columns, show it. From the viewer, `q` comes back |
| `:fork!` | As `F`, and sending the fork archives this session; the composer's border says so. Only from the session transcript; elsewhere it says so |
| `:{count}` | Go to that line number in the focused pane, as `{count}G` |
| `:set nu`, `:set rnu` | Line numbers (ADR-53): `nu` numbers each line of an artifact or transcript item, `rnu` counts from the cursor, both is hybrid and the default. `no` turns one off, `inv` or `!` flips it; long names work. Lasts for the run |
