# 0019. The review journey's product rules

- **Status:** accepted by the owner at slice B gate 2.
- **Answers:** the owner questions of spike S9 and the slice B triage. Revises prototype ADR-10 (its deferred label ships) and ADR-17 (the comments route ships on `main`).

## Decision

- **Comments are read per task.** `/v2/tasks/:taskId/artifact-comments` ships as a direct commit on `main` that the owner reviews and deploys, ahead of slice B's first production run. The unscoped `/v2/artifact-comments` becomes `excluded` in the inventory once the TUI reads the scoped route ([0008](0008-client-surface-inventory.md)).
- **A comment create is idempotent per id.** In the same server change, `comments.create` returns the earlier result for an id the same author already created on the same artifact, as `sessions.v2.continue` does per message id. A retry after a dropped connection answers cleanly.
- **`S` sends and resolves**, the web's default. `:send-comments` sends without resolving. Where no session can take the message, the comments are copied with OSC 52, and inside tmux the notice adds a one-line hint about `set-clipboard`, which the TUI cannot detect.
- **A tool card opens what it wrote.** `ga` on a focused tool card opens the artifact the call wrote, matched exactly by path against the task's artifacts when the card is drawn. The card shows a marker when it has one. The transcript fold does not change.
- **No automatic expand and no automatic open.** The session header shows the artifact count, and `a` opens the list. An artifact the agent writes never takes the view.
- **The open artifact is remembered per session in memory**, and lost on restart.
- **Split from 120 columns.** At 120 columns or more the pane sits beside the transcript. Below that it replaces it, and `Tab` swaps. The threshold is a guess that gate 3's recording checks.
- **TUI keys only.** `q` closes the pane and `Tab` moves focus. The web's `s` and `Shift+H`/`Shift+L` are not added.
- **Comment access on shared tasks.** The owner half of `task-permissions` is built. Grants from `/v2/task-user-acls` and `/v2/task-organization-acls` stay deferred, and on a shared task the server's typed 403 shows its reason. The inventory row covers the owner half and names the deferred grants.
- **Pages that need a browser say so.** When the worker reports scripts or external resources in a page, the pane shows one row, "Static preview, scripts did not run", with an OSC 8 link to the artifact on the web. The link uses `appOrigin` from discovery. On devstack it uses the stack's web route.

## Why

Parity is the program's rule, and each choice either matches the web or adapts a browser-only behavior to the terminal the way the mobile web does. The owner's daily loop is watching an agent work and then reviewing what it wrote, so the tool-card link is the entry point that matters most. Agents can still break the mockup rule, and a page whose scripts built half its layout would otherwise look like a TUI rendering bug.
