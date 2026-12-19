# openlayer-tui keys

Vim-style modal keys for slices A and B. The source of truth is the key tables in `app/src/keys.rs`. A test there fails when a section below differs from its table, so a key bound in code is listed here, and a key listed here is bound.

Exactly one layer takes the keys at a time: the unreachable-server panel while the server cannot be reached, sign-in while signed out, else the open overlay (command line, key help, quit question, interrupt question), else the screen. A key bound nowhere in that layer does nothing, and the bottom line says so.

A count typed before a motion repeats it: `3j` moves down three rows. Before `gg` or `G` it is the row to go to: `12G` goes to row 12. A leading `0` is not a count. A sequence that matches no binding is dropped, with its count. A sequence or count is also dropped when the layer changes, so a `g` typed on one screen never joins an `h` typed on the next.

A paste is text, never keys. In the composer and the comment editor it keeps its line breaks. On the filter, the command line, and the artifact search its line breaks become spaces. Anywhere else it is dropped.

## Key rules

From prototype ADR-59.

1. Movement, modes, `q`, and `Esc` follow vim. `q` goes back one level and never quits; `:q` and `ctrl-c` quit. `Esc` cancels a prompt, a mode, or a filter, and never otherwise navigates.
2. A lowercase letter acts on the item under the cursor and stays local: `y`, `n`. A doubled one does too, as vim's `dd` does.
3. A capital changes the session or talks to the agent: `S`, `Q`, `X`, `I`, `Y`.
4. `g` and a letter move the keys somewhere: `gh`. `gg` goes to the top.
5. Rare, cascading, or irreversible actions are `:` commands only: `:logout`.
6. One key per action. Arrow and page keys may repeat a letter's motion.
7. A single letter may show or hide a view: `o` on Home.

## Line numbers

From prototype ADR-53.

The artifact and the transcript number the rows that `j` and `k` stop on, so `5j` lands on the row that reads 5, and `12G` or `:12` on row 12. The number is on a row's first line. In the artifact a row is a block, and all cells of a table row are one. In the transcript it is an item, the folded turns before a compaction, the text still streaming with the messages not yet confirmed, or a queued message.

At start the cursor's row shows its own number and the others their distance from it. `:set nu` and `:set rnu` turn each kind on for this run, `nonu` and `nornu` turn them off, and `nu!` and `rnu!` flip them. The long names `number` and `relativenumber` work in the same forms.

## Esc, ctrl-c, and colon

`Esc`, `ctrl-c`, and `:` mean the same kind of thing everywhere, and no layer binds them to anything else. While a write's outcome is unknown, quitting asks once; `y` or a second `ctrl-c` quits, and `n` or `Esc` stays.

| Layer | `Esc` | `ctrl-c` | `:` |
|---|---|---|---|
| Server unreachable | Nothing | Quit | Nothing |
| Sign in | Cancel the browser sign-in | Quit | Nothing |
| Home | Clear the filter | Quit | Command line |
| Home filter | Clear the filter and leave it | As `Esc` | Type it |
| Session list | Nothing | Quit | Command line |
| Session transcript | Nothing | Quit | Command line |
| Composer (insert mode) | Back to normal mode, keeping the draft; an edit of a queued message is dropped | As `Esc` | Type it |
| Command line | Cancel | As `Esc` | Type it |
| Key help | Close | Quit | Nothing |
| Quit question | Stay | Quit | Nothing |
| Interrupt question | Cancel | Quit | Nothing |
| Artifact list | Nothing | Quit | Command line |
| Artifact viewer | Clear the search | Quit | Command line |
| Block selection | Back to the viewer | As `Esc` | Nothing |
| Comment editor (insert mode) | Back to the viewer, keeping the draft | As `Esc` | Type it |
| Comments column | Back to the viewer | Quit | Command line |
| Outline | Back to the viewer | Quit | Command line |
| Artifact search | Cancel | As `Esc` | Type it |
| Owner picker | Cancel | Quit | Nothing |

## Server unreachable

| Keys | Action |
|---|---|
| `Enter` | Try to reach the server again |

## Sign in

| Keys | Action |
|---|---|
| `Enter` | Sign in with a browser |

The sign-in screen shows over the last screen, so signing in again lands where you were.

## Home

| Keys | Action |
|---|---|
| `j`, `Down` | Next task |
| `k`, `Up` | Previous task |
| `gg` | First task |
| `G` | Last task |
| `ctrl-d` | Half a screen down |
| `ctrl-u` | Half a screen up |
| `Enter` | Open the task |
| `/` | Filter by name |
| `o` | Whose tasks |
| `?` | Show these keys |

`o` switches between your tasks and everyone's.

## Home filter

| Keys | Action |
|---|---|
| Any character | Type it |
| `Backspace` | Delete the last character; on an empty filter, leave it |
| `Enter` | Keep the filter |

The filter matches a task's name or slug, ignoring case.

## Session list

| Keys | Action |
|---|---|
| `j`, `Down` | Next session |
| `k`, `Up` | Previous session |
| `gg` | First session |
| `G` | Last session |
| `Enter` | Open the session |
| `y` | Approve the oldest tool call waiting in this session |
| `n` | Deny the oldest tool call waiting in this session |
| `Y` | Approve every tool call waiting now in this session |
| `gh` | Home |
| `?` | Show these keys |
| `Tab` | The keys to the artifact pane |
| `a` | Show the task's artifacts |
| `/` | Search the open artifact's text |

A task opens on its sessions, most recently active first, archived last (ADR-58). `y`, `n`, and `Y` act on the session under the cursor. Until that session's approvals have loaded, they say to open the session.

## Session transcript

| Keys | Action |
|---|---|
| `j`, `Down` | Next item |
| `k`, `Up` | Previous item |
| `gg` | First item |
| `G` | Last item; the cursor then follows new items |
| `ctrl-d` | Half a screen down |
| `ctrl-u` | Half a screen up |
| `PageDown` | A screen down |
| `PageUp` | A screen up |
| `i` | Write in the composer |
| `Enter` | Expand or collapse |
| `S` | Send the composer's text, queued while the agent works; on a queued message, send it now |
| `Q` | Queue the composer's text; sends it while the agent is idle |
| `X` | Interrupt the agent's turn |
| `I` | Interrupt the agent's turn and send the composer's text; asks first while subagents run |
| `y` | Approve the tool call under the cursor, else the oldest waiting |
| `n` | Deny the tool call under the cursor, else the oldest waiting |
| `Y` | Approve every tool call waiting now |
| `dd` | Remove the queued message under the cursor |
| `q` | Back to the session list |
| `gh` | Home |
| `?` | Show these keys |
| `Tab` | The keys to the artifact pane |
| `a` | Show the task's artifacts |
| `/` | Search the open artifact's text |
| `ga` | Open the artifact the tool call wrote |
| `e` | Edit the queued message under the cursor |
| `A` | Turn auto-accept edits on or off |

## Composer (insert mode)

| Keys | Action |
|---|---|
| Any character | Type it |
| `Enter` | Send, queued while the agent works, then back to normal mode |
| `ctrl-j` | New line |
| `Backspace` | Delete the last character |
| `ctrl-u` | Delete back to the start of the line |
| `ctrl-n` | Next slash command in the menu |
| `ctrl-p` | Previous slash command in the menu |
| `ctrl-y` | Complete the slash command chosen in the menu |

After `Enter` the composer is empty and the keys are in normal mode, so `y` and `n` answer approvals. With an approval waiting, the text denies it as feedback instead of sending. As on the web, `Enter` and `S` queue the text while the agent works (running or waiting for its usage limit) and send it otherwise; `Q` also queues while the agent waits for an approval decision.

Typing a `/` word opens the slash command menu over the composer: the commands and skills the session's host reported for its working directory, else for the host, else the web's default list. `ctrl-n` and `ctrl-p` choose and `ctrl-y` completes the word; `Enter` still sends the text as typed.

## Command line

| Keys | Action |
|---|---|
| Any character | Type it |
| `Backspace` | Delete the last character; on an empty line, leave it |
| `Enter` | Run the command |

## Key help

| Keys | Action |
|---|---|
| `j`, `Down` | Scroll down |
| `k`, `Up` | Scroll up |
| `q` | Close |
| `/` | Close, and search the open artifact's text |

`?` lists the keys of the layer it was pressed in.

## Quit question

| Keys | Action |
|---|---|
| `y` | Quit anyway |
| `n` | Stay |

## Interrupt question

| Keys | Action |
|---|---|
| `y` | Interrupt and send |
| `n` | Keep the subagents running |

`I` asks this when the composer has text and subagents are still working, because an interrupted subagent cannot be resumed; `S` on a queued message asks it while subagents work. `y` sends the composer's text as it is then, or the queued message. An interrupt with `X` never asks, as on the web. `I` does nothing while the agent isn't working, as the web offers interrupt-and-send only then; `S` sends.

## Artifact list

| Keys | Action |
|---|---|
| `j` | Next artifact |
| `k` | Previous artifact |
| `gg` | First artifact |
| `G` | Last artifact |
| `Enter` | Open the artifact |
| `q` | Close the artifact pane |
| `Tab` | Back to the conversation; the list stays |
| `/` | Search the open artifact's text |
| `?` | Show these keys |

## Artifact viewer

| Keys | Action |
|---|---|
| `j` | Next block |
| `k` | Previous block |
| `gg` | First block |
| `G` | Last block |
| `ctrl-d` | Half a screen down |
| `ctrl-u` | Half a screen up |
| `ctrl-f` | A screen down |
| `ctrl-b` | A screen up |
| `zl` | Scroll a wide table or code half a screen right |
| `zh` | Scroll a wide table or code half a screen left |
| `]c` | Next block with a thread |
| `[c` | Previous block with a thread |
| `v` | Select whole blocks |
| `c` | Comment on the cursor block |
| `a` | Approve the cursor block |
| `r` | Resolve the cursor block's thread |
| `t` | Show or hide the comments |
| `f` | Show the artifact full screen, or split the screen again |
| `gc` | Move through every comment |
| `o` | Show or hide the outline |
| `go` | Move through the headings |
| `/` | Search the artifact's text |
| `n` | Next match |
| `N` | Previous match |
| `Enter` | Open the embedded artifact |
| `q` | Back to the artifact this one was opened from, else the list |
| `S` | Send the open comments to the agent and resolve them; copies them on a task |
| `Tab` | Back to the conversation; the artifact stays |
| `?` | Show these keys |

From 120 columns the artifact sits beside the conversation. It fills the screen instead while `f` holds, until `f` again or the pane closes, and while the outline or the comments show where the split would leave the document under 60 columns of text. `Tab` then swaps to the conversation, which fills the screen too. Where the screen is too narrow to split, `f` changes nothing and says so.

The outline and the comments show together while the document keeps those 60 columns, from 128 columns on a full screen. On a narrower one the comments show and the outline waits, and `o` says so; the one that has the keys always shows.

## Block selection

| Keys | Action |
|---|---|
| `j` | Select the next block too |
| `k` | Select the previous block too |
| `c` | Comment on the selected blocks |
| `/` | Search the artifact's text |

## Comment editor (insert mode)

| Keys | Action |
|---|---|
| Any character | Type it |
| `Enter` | Post the comment |
| `ctrl-j` | New line |
| `Backspace` | Delete the last character |

A draft left with `Esc` comes back when `c` starts a comment on the same blocks, while the artifact stays open.

## Comments column

| Keys | Action |
|---|---|
| `j` | Next comment |
| `k` | Previous comment |
| `Enter` | Go to the comment's block |
| `r` | Resolve the thread |
| `f` | Show open, resolved, or all comments |
| `q` | Back to the document |
| `/` | Search the artifact's text |

## Outline

| Keys | Action |
|---|---|
| `j` | Next heading |
| `k` | Previous heading |
| `gg` | First heading |
| `G` | Last heading |
| `ctrl-d` | Half a screen down |
| `ctrl-u` | Half a screen up |
| `ctrl-f` | A screen down |
| `ctrl-b` | A screen up |
| `Enter` | Go to the heading, at the top of the screen |
| `q` | Back to the document |
| `/` | Search the artifact's text |
| `?` | Show these keys |

While the document has the keys, the outline marks the section the cursor is in. `go` on a hidden outline shows it until the keys go back.

## Artifact search

| Keys | Action |
|---|---|
| Any character | Type it |
| `Backspace` | Delete the last character; on an empty search, leave it |
| `Enter` | Go to the next match |

`/` opens the search from the artifact, a selection in it, its outline, its comments, the artifact list, the transcript, the session list, and the key help. `Enter` moves the keys to the document, where they stay with or without a match. `Esc` gives them back to the side `/` was pressed on. On a screen too narrow for both sides the artifact shows while the search is typed. With no artifact open, on a page or an image, or before the text has loaded, the search still takes what is typed, so no letter runs as a key; `Enter` then says why there is nothing to search, and the keys go back.

The search reads the artifact's text without its markdown syntax, ignoring case, and starts below the cursor's row. Every match is highlighted until `Esc`. `n` and `N` take counts and go on from the other end with a notice. They work while the artifact has the keys. In the transcript and the session list `n` denies a tool call, but not while a search is on: there it only says to end the search first.

## Owner picker

| Keys | Action |
|---|---|
| `j`, `Down` | Next person |
| `k`, `Up` | Previous person |
| `gg` | First person |
| `G` | Last person |
| `Space` | Select or clear the person under the cursor |
| `Enter` | List the selected people's tasks on Home; with no one selected, everyone's |

`:owners` opens it from any screen. `Enter` shows Home in everyone's scope, narrowed to the people selected; `o` on Home still switches to your tasks and back.

## Commands

| Command | Action |
|---|---|
| `:q`, `:quit` | Quit; asks once while a write waits to be confirmed |
| `:q!`, `:quit!` | Quit without asking |
| `:logout` | Sign out of openlayer-tui; the CLI stays signed in |
| `:send-comments` | Send the open artifact's comments to the agent without resolving them |
| `:reload` | Load the open artifact again, retrying what failed to render |
| `:bypass` | Turn bypass permissions on or off for the open session; the agent then runs every tool without asking |
| `:archive` | Archive the open session |
| `:unarchive` | Unarchive the open session |
| `:owners` | Pick whose tasks Home lists in everyone's scope |
| `:rename` | Rename the open session: `:rename <title>` |
| `:{number}` | Go to the line with that number in the artifact or the transcript |
| `:set` | Line numbers for this run: `:set nu` (or `number`) each line's own, `:set rnu` (or `relativenumber`) the distance from the cursor; `nonu` and `nornu` turn them off, `nu!` and `rnu!` flip them |

Commands ignore case. An unknown command does nothing, and the bottom line says so.
