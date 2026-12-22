# openlayer-tui keys

Vim-style modal keys for slices A and B. The source of truth is the key tables in `app/src/keys.rs`. A test there fails when a section below differs from its table, so a key bound in code is listed here, and a key listed here is bound.

Exactly one layer takes the keys at a time: the unreachable-server panel while the server cannot be reached, sign-in while signed out, else the open overlay (command line, key help, quit question, interrupt question), else the screen. A key bound nowhere in that layer does nothing, and the bottom line says so.

A count typed before a motion repeats it: `3j` moves down three rows. Before `gg` or `G` it is the row to go to: `12G` goes to row 12. A leading `0` is not a count. A sequence that matches no binding is dropped, with its count. A sequence or count is also dropped when the layer changes, so a `g` typed on one screen never joins an `h` typed on the next.

A paste is text, never keys. In the composer and the comment editor it keeps its line breaks and goes in at the cursor, or in place of a selection. On the filter, the command line, and the search its line breaks become spaces. Anywhere else it is dropped.

## Key rules

1. Movement, modes, `q`, and `Esc` follow vim. `q` goes back one level and never quits; `:q` and `ctrl-c` quit. `Esc` cancels a prompt, a mode, or a filter, and never otherwise navigates.
2. A lowercase letter acts on the item under the cursor and stays local: `y`, `n`. A doubled one does too, as vim's `dd` does.
3. A capital changes the session or talks to the agent: `S`, `Q`, `X`, `I`, `Y`.
4. `g` and a letter move the keys somewhere: `gh`. `gg` goes to the top.
5. Rare, cascading, or irreversible actions are `:` commands only: `:logout`.
6. One key per action. Arrow and page keys may repeat a letter's motion.
7. A single letter may show or hide a view: `o` on Home.

Inside a message box letters are vim's, so rules 2 and 3 do not hold there. None of them reaches the agent.

## Line numbers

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
| Session list | End the search | Quit | Command line |
| Session transcript | End the search | Quit | Command line |
| Composer (insert mode) | The box's normal mode | As `Esc` | Type it |
| Message box (normal mode) | Drop a half-typed command | Leave the box, as `q` | Nothing |
| Message box (visual mode) | The box's normal mode | As `Esc` | Nothing |
| Command line | Cancel | As `Esc` | Type it |
| Key help | Close | Quit | Nothing |
| Quit question | Stay | Quit | Nothing |
| Interrupt question | Cancel | Quit | Nothing |
| Artifact list | End the search | Quit | Command line |
| Artifact viewer | End the search | Quit | Command line |
| Block selection | Back to the viewer | As `Esc` | Nothing |
| Comment editor (insert mode) | The box's normal mode | As `Esc` | Type it |
| Comments column | Back to the viewer | Quit | Command line |
| Outline | Back to the viewer | Quit | Command line |
| Search | Cancel | As `Esc` | Type it |
| Launch | Nothing | Quit | Command line |
| Launch directory | Cancel | As `Esc` | Type it |
| Drafts | Cancel | Quit | Nothing |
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

## Sessions and artifacts

A task's screen and a session's screen have two sides: the sessions or the transcript, and the artifacts. The side with the keys has a filled title and the cursor's bar. `Tab` moves the keys, and the other side keeps a thin mark where its cursor is.

The artifact list shows by itself once the task has an artifact, and the keys stay where they were. `q` on the list closes it for that session, or that task's screen, until the TUI ends; `a` shows it again. Below 120 columns one side fills the screen and `Tab` swaps them.

These keys mean the same on both sides: the motions, `ctrl-d`, `ctrl-u`, `ctrl-f`, and `ctrl-b`, `/` with `n`, `N`, and `Esc`, and `f`, which gives the side with the keys the whole screen or splits it again.

## Session list

| Keys | Action |
|---|---|
| `j`, `Down` | Next session |
| `k`, `Up` | Previous session |
| `gg` | First session |
| `G` | Last session |
| `ctrl-d` | Half a screen down |
| `ctrl-u` | Half a screen up |
| `ctrl-f` | A screen down |
| `ctrl-b` | A screen up |
| `Enter` | Open the session |
| `y` | Approve the oldest tool call waiting in this session |
| `n` | Deny the oldest tool call waiting in this session; while a search is on, next match |
| `Y` | Approve every tool call waiting now in this session |
| `gh` | Home |
| `?` | Show these keys |
| `Tab` | The keys to the artifact pane |
| `a` | Show the task's artifacts |
| `/` | Search the sessions' titles |
| `N` | Previous match |
| `f` | Show the sessions full screen, or split the screen again |

A task opens on its sessions, most recently active first, archived last. `y`, `n`, and `Y` act on the session under the cursor. Until that session's approvals have loaded, they say to open the session.

## Session transcript

| Keys | Action |
|---|---|
| `j`, `Down` | Next item |
| `k`, `Up` | Previous item |
| `gg` | First item |
| `G` | Last item; the cursor then follows new items |
| `ctrl-d` | Half a screen down |
| `ctrl-u` | Half a screen up |
| `ctrl-f`, `PageDown` | A screen down |
| `ctrl-b`, `PageUp` | A screen up |
| `i` | Write in the composer |
| `Enter` | Expand or collapse |
| `S` | Send the composer's text, queued while the agent works; on a queued message, send it now |
| `Q` | Queue the composer's text; sends it while the agent is idle |
| `X` | Interrupt the agent's turn |
| `I` | Interrupt the agent's turn and send the composer's text; asks first while subagents run |
| `y` | Approve the tool call under the cursor, else the oldest waiting |
| `n` | Deny the tool call under the cursor, else the oldest waiting; while a search is on, next match |
| `Y` | Approve every tool call waiting now |
| `dd` | Remove the queued message under the cursor |
| `q` | Back to the session list |
| `gh` | Home |
| `?` | Show these keys |
| `Tab` | The keys to the artifact pane |
| `a` | Show the task's artifacts |
| `/` | Search the transcript |
| `N` | Previous match |
| `f` | Show the session full screen, or split the screen again |
| `ga` | Open the artifact the tool call wrote |
| `e` | Edit the queued message under the cursor |
| `A` | Turn auto-accept edits on or off |
| `F` | Fork from the message of yours under the cursor, into a new session |

`ctrl-d`, `ctrl-u`, `ctrl-f`, and `ctrl-b` scroll by rows, through a message taller than the screen too. A screen keeps two rows of the one before it. With a count they move by as many items as the screen shows.

## Composer (insert mode)

| Keys | Action |
|---|---|
| Any character | Type it |
| `Enter` | Send, queued while the agent works, then back to the transcript |
| `shift+Enter` | New line |
| `ctrl-j` | New line, where the terminal does not tell shift+Enter from Enter |
| `ctrl-g` | Edit the text in $VISUAL or $EDITOR |
| `Backspace` | Delete the character before the cursor |
| `ctrl-u` | Delete back to the start of the line |
| `Left` | Left |
| `Right` | Right |
| `Up` | Up a line |
| `Down` | Down a line |
| `ctrl-n` | Next slash command in the menu |
| `ctrl-p` | Previous slash command in the menu |
| `ctrl-y` | Complete the slash command chosen in the menu |
| `ctrl-t` | While forking, archive the session it forks from, or keep it |

After `Enter` the composer is empty and the transcript has the keys, so `y` and `n` answer approvals. With an approval waiting, the text denies it as feedback instead of sending. As on the web, `Enter` and `S` queue the text while the agent works (running or waiting for its usage limit) and send it otherwise; `Q` also queues while the agent waits for an approval decision.

`F` on a message of yours opens the box with that message's text. `Enter` starts a new session that knows only what came before the message, and `q` leaves the fork and puts your draft back. The new session opens at once. When the server refuses it, the text comes back to the box it was sent from.

Typing a `/` word opens the slash command menu over the composer: the commands and skills the session's host reported for its working directory, else for the host, else the web's default list. `ctrl-n` and `ctrl-p` choose and `ctrl-y` completes the word before the cursor; `Enter` still sends the text as typed.

## Message box (normal mode)

| Keys | Action |
|---|---|
| `Enter` | Send the message, or post the comment |
| `ctrl-g` | Edit the text in $VISUAL or $EDITOR |
| `q` | Back to the transcript or the document, keeping the draft |
| `?` | Show these keys |
| `i` | Insert before the cursor; after an operator, inside a text object |
| `a` | Insert after the cursor; after an operator, around a text object |
| `I` | Insert at the start of the line |
| `A` | Insert at the end of the line |
| `o` | Insert on a new line below |
| `O` | Insert on a new line above |
| `h`, `Left` | Left |
| `l`, `Right` | Right |
| `j`, `Down` | Down a line |
| `k`, `Up` | Up a line |
| `w` | Next word |
| `b` | Start of the word |
| `e` | End of the word |
| `0` | Start of the line |
| `^` | First character of the line that is not a space |
| `$` | End of the line |
| `gg` | First line |
| `G` | Last line |
| `f` | To the next character you type, on the line |
| `F` | Back to the character you type |
| `t` | To just before the next character you type |
| `T` | Back to just after the character you type |
| `;` | Repeat the last f, F, t, or T |
| `,` | Repeat it the other way |
| `d` | Delete what the next motion or text object covers; dd a line |
| `c` | Delete it and insert; cc a line |
| `y` | Copy it; yy a line |
| `D` | Delete to the end of the line |
| `C` | Delete to the end of the line and insert |
| `x` | Delete the character under the cursor |
| `r` | Replace it with the character you type |
| `J` | Join the next line to this one |
| `p` | Paste the clipboard after the cursor |
| `P` | Paste the clipboard before the cursor |
| `u` | Undo |
| `ctrl-r` | Redo |
| `v` | Select characters |
| `V` | Select lines |

The composer and the comment editor share these keys. `Esc` from insert mode comes here, and pressed again does nothing, because the transcript's keys act on the agent. `q` leaves and keeps the draft, except that leaving an edit of a queued message drops the edit. `i` in the transcript, or `c` on the same blocks, goes back to it. A draft stays with its session, or with its artifact in that session, until the TUI ends.

A text object follows an operator, or `i` and `a` in visual mode: `w` a word, a quote (`"`, `'`, or a backtick), or a bracket (`(`, `[`, `{`, `<`, or their closing ones; `b` and `B` are `(` and `{`). So `ciw` changes a word and `di"` empties a string. Counts work on motions and operators: `d2w`, `3dd`.

Copying and deleting put the text on the system clipboard, and `p` pastes it, as Neovim does with `clipboard=unnamedplus`. Over SSH the clipboard can be written and not read, so there `p` pastes what the box copied or deleted last.

`ctrl-g` opens the text in `$VISUAL`, else `$EDITOR`, else `vi`. Save and quit to bring it back; an editor that ends with an error changes nothing. An editor with its own window must wait until you close the file, as `code --wait` does. The session goes on meanwhile.

`.`, `W`, `B`, `E`, `>>`, `<<`, macros, marks, named registers, and search inside the box are not there. `ctrl-g` is for those.

## Message box (visual mode)

| Keys | Action |
|---|---|
| `d` | Delete the selection |
| `x` | Delete the selection |
| `c` | Delete the selection and insert |
| `y` | Copy the selection |
| `p` | Paste the clipboard over the selection |
| `i` | Select inside: w, a quote, or a bracket follows |
| `a` | Select around: w, a quote, or a bracket follows |
| `v` | Select characters; again, back to normal mode |
| `V` | Select lines; again, back to normal mode |
| `h`, `Left` | Left |
| `l`, `Right` | Right |
| `j`, `Down` | Down a line |
| `k`, `Up` | Up a line |
| `w` | Next word |
| `b` | Start of the word |
| `e` | End of the word |
| `0` | Start of the line |
| `^` | First character of the line that is not a space |
| `$` | End of the line |
| `gg` | First line |
| `G` | Last line |
| `f` | To the next character you type, on the line |
| `F` | Back to the character you type |
| `t` | To just before the next character you type |
| `T` | Back to just after the character you type |
| `;` | Repeat the last f, F, t, or T |
| `,` | Repeat it the other way |
| `ctrl-g` | Edit the text in $VISUAL or $EDITOR |
| `?` | Show these keys |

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
| `/` | Close, and search |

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
| `ctrl-d` | Half a screen down |
| `ctrl-u` | Half a screen up |
| `ctrl-f` | A screen down |
| `ctrl-b` | A screen up |
| `Enter` | Open the artifact |
| `q` | Close the artifact pane |
| `Tab` | Back to the conversation; the list stays |
| `/` | Search the artifacts' names |
| `n` | Next match |
| `N` | Previous match |
| `f` | Show the artifacts full screen, or split the screen again |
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

From 120 columns the artifact sits beside the conversation. It fills the screen instead while `f` holds, on either side, until `f` again or the pane closes, and while the outline or the comments show where the split would leave the document under 60 columns of text. `Tab` then swaps to the conversation, which fills the screen too. Where the screen is too narrow to split, `f` changes nothing and says so.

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
| `shift+Enter` | New line |
| `ctrl-j` | New line, where the terminal does not tell shift+Enter from Enter |
| `ctrl-g` | Edit the text in $VISUAL or $EDITOR |
| `Backspace` | Delete the character before the cursor |
| `ctrl-u` | Delete back to the start of the line |
| `Left` | Left |
| `Right` | Right |
| `Up` | Up a line |
| `Down` | Down a line |

A draft left with `q` comes back when `c` starts a comment on the same blocks.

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

## Search

| Keys | Action |
|---|---|
| Any character | Type it |
| `Backspace` | Delete the last character; on an empty search, leave it |
| `Enter` | Go to the next match |

`/` searches the side that has the keys. `Enter` goes to the first match after the cursor, `n` and `N` to the next and the one before, with counts, and past an end they go on from the other with a notice. `Esc` ends the search. Case never matters, and every match is highlighted.

| Side | What it searches |
|---|---|
| Session list | The sessions' titles |
| Session transcript | Messages, thinking, and tool calls with their input and result. A collapsed one that holds the match opens |
| Artifact list | The artifacts' names |
| Artifact viewer, a selection in it, its outline, and its comments | The artifact's text, without its markdown syntax. The document gets the keys |

In the transcript and the session list `n` denies a tool call, but not while a search is on, whether or not it found anything. While a search is on on the artifacts' side, `n` there only says to end that search first. A search of the session list is still on after opening a session and coming back.

The turns folded by a compaction cannot be opened, so a search that matches only there says so. Text still streaming and queued messages are not searched. On a page or an image, or before an artifact's text has loaded, the search still takes what is typed, so no letter runs as a key, and `Enter` says why there is nothing to search.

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

## Launch

| Keys | Action |
|---|---|
| `j`, `Down` | Next setting |
| `k`, `Up` | Previous setting |
| `l`, `Right` | Next choice |
| `h`, `Left` | Previous choice |
| `Enter` | Type the directory; on another setting, next choice |
| `i` | Write the prompt |
| `S` | Launch |
| `q` | Back; what you wrote is kept for this run |
| `?` | Show these keys |

`:new` launches a new task, `:new-session` a new session on the open task, and `:drafts` a draft saved in the web app. The screen opens with the keys in the prompt, where `Enter` launches; `Esc` and then `q` move them to the settings above it. Every setting starts at a default, and what the screen shows is what is sent. Another host starts again at that host's directory, because a path belongs to one machine.

A new task on an offline host waits until the host reconnects. The server refuses a new session or a fork there, so the TUI does too.

## Launch directory

| Keys | Action |
|---|---|
| Any character | Type it |
| `Backspace` | Delete the last character |
| `ctrl-u` | Delete it all |
| `Enter` | Use this directory; an empty one is the default again |

## Drafts

| Keys | Action |
|---|---|
| `j`, `Down` | Next draft |
| `k`, `Up` | Previous draft |
| `gg` | First draft |
| `G` | Last draft |
| `Enter` | Open the draft to launch it |

A draft with a ticket or a workspace set up in the web app is launched there: launching it from here would erase them.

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
| `:new` | Launch a new task |
| `:new-session` | Launch a new session on the open task |
| `:drafts` | List your drafts from the web, to launch one |
| `:rename` | Rename the open session: `:rename <title>` |
| `:{number}` | Go to the line with that number in the artifact or the transcript |
| `:set` | Line numbers for this run: `:set nu` (or `number`) each line's own, `:set rnu` (or `relativenumber`) the distance from the cursor; `nonu` and `nornu` turn them off, `nu!` and `rnu!` flip them |

Commands ignore case. An unknown command does nothing, and the bottom line says so.
