# openlayer-tui keys

Vim-style modal keys for slice A. The source of truth is the key tables in `app/src/keys.rs`. A test there fails when a section below differs from its table, so a key bound in code is listed here, and a key listed here is bound.

Exactly one layer takes the keys at a time: the unreachable-server panel while the server cannot be reached, sign-in while signed out, else the open overlay (command line, key help, quit question, interrupt question), else the screen. A key bound nowhere in that layer does nothing, and the bottom line says so.

A count typed before a motion repeats it: `3j` moves down three rows. A leading `0` is not a count. A sequence that matches no binding is dropped, with its count. A sequence or count is also dropped when the layer changes, so a `g` typed on one screen never joins an `h` typed on the next.

A paste is text, never keys. In the composer it keeps its line breaks. On the filter and the command line its line breaks become spaces. Anywhere else it is dropped.

## Key rules

From prototype ADR-59.

1. Movement, modes, `q`, and `Esc` follow vim. `q` goes back one level and never quits; `:q` and `ctrl-c` quit. `Esc` cancels a prompt, a mode, or a filter, and never otherwise navigates.
2. A lowercase letter acts on the item under the cursor and stays local: `y`, `n`. A doubled one does too, as vim's `dd` does.
3. A capital changes the session or talks to the agent: `S`, `Q`, `X`, `I`, `Y`.
4. `g` and a letter move the keys somewhere: `gh`. `gg` goes to the top.
5. Rare, cascading, or irreversible actions are `:` commands only: `:logout`.
6. One key per action. Arrow and page keys may repeat a letter's motion.
7. A single letter may show or hide a view: `o` on Home.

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
| Composer (insert mode) | Back to normal mode, keeping the draft | As `Esc` | Type it |
| Command line | Cancel | As `Esc` | Type it |
| Key help | Close | Quit | Nothing |
| Quit question | Stay | Quit | Nothing |
| Interrupt question | Cancel | Quit | Nothing |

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
| `q` | Nothing; the status line shows :q to quit |
| `?` | Show these keys |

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

A session opens on its oldest tool call waiting for approval, else on the last item. `Enter` expands or collapses a tool call or a thinking block. `q` returns to the session list with the cursor on this session.

Queued messages are rows after the last item: `j` from the last item moves into the queue, and `G` goes to the newest queued message. On a queued message, `S` sends it now, interrupting the turn, as the web's send-now does; while subagents run it asks first. `dd` removes it at once. Either takes the message off the queue at once and puts it back if the server refuses. If the message was already delivered, the bottom line says so. Editing a queued message is not bound.

## Composer (insert mode)

| Keys | Action |
|---|---|
| Any character | Type it |
| `Enter` | Send, queued while the agent works, then back to normal mode |
| `ctrl-j` | New line |
| `Backspace` | Delete the last character |
| `ctrl-u` | Delete back to the start of the line |

After `Enter` the composer is empty and the keys are in normal mode, so `y` and `n` answer approvals. With an approval waiting, the text denies it as feedback instead of sending. As on the web, `Enter` and `S` queue the text while the agent works (running or waiting for its usage limit) and send it otherwise; `Q` also queues while the agent waits for an approval decision.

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

## Commands

| Command | Action |
|---|---|
| `:q`, `:quit` | Quit; asks once while a write waits to be confirmed |
| `:q!`, `:quit!` | Quit without asking |
| `:logout` | Sign out of openlayer-tui; the CLI stays signed in |

Commands ignore case. An unknown command does nothing, and the bottom line says so.
