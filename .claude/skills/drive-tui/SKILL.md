---
name: drive-tui
description: Drive the real openlayer-tui binary from the shell to test a TUI change end to end, one key at a time, reading the screen as text and the Rex window as pixels. Use when checking, reproducing, or screenshotting openlayer-tui behavior against a devstack.
---

# Drive the TUI

`apps/openlayer-tui/e2e/drive.ts` runs the real binary in a terminal it owns and hands back a run handle. Every command after `start` takes the handle, so you can read the screen between keys and decide the next one. `bun apps/openlayer-tui/e2e/drive.ts help` lists every command.

## Steps

1. **Bring up the devstack** with the `test-it-locally` skill. `bun --bun run devstack status` must say `API healthcheck: passed`.
2. **Pick the backend.** `tmux` (the default) runs headless and fits text, keys, layout, and the status line. `rex` puts the TUI on the kitty path real users get; pick it only to see pixels.
3. **Start.** `start` builds with cargo first, so the run tests the code on disk. `--stack-root DIR` runs the TUI with `--env devstack:<id>` for the devstack of the checkout at `DIR`. Arguments after `--` go to the TUI: a task id or slug opens that task, and `--server <url>` picks a server instead of a devstack. A server run reads `<url>/.well-known/openlayer` after the first frame and remembers the server in `$OPENLAYER_HOME/tui-state.json`, so give it a throwaway `OPENLAYER_HOME` unless you mean to change the user's default. Against production, only read: never approve a device code.
    ```sh
    D=apps/openlayer-tui/e2e/drive.ts
    h=$(bun $D start --stack-root . --cwd /tmp)
    bun $D wait "$h" 'Your tasks' --timeout 15000
    ```
    Use a `--cwd` with no `.openlayer/tasks` link above it, or the TUI opens that task instead of Home.
4. **Sign in, once per stack.** Signed out, the TUI shows a sign-in panel. Send `Enter`, read the `https://auth.<stack>.localhost/ui/v2/login/device?user_code=...` link from the screen, open it in the stack's agent-browser session (`test-it-locally`, step 4), press Continue, pick the test user, and Allow. The TUI saves `~/.openlayer/openlayer/tui-session-devstack-<stack>.json` (mode 0600), and later runs reuse it. A server's file is `tui-session-server-<id>.json`, where `<id>` is the native app's server id. `:logout` removes only the current file and leaves other servers' files and the CLI's `session-*.json` alone.
5. **Loop: keys, then wait, then judge.** Send keys with `keys` (key names such as `Enter`, `S-Enter`, `Escape`, `C-c`; any other argument is typed as text, so `3j` sends a count and a motion), `type`, or `paste`. Then `wait` for a pattern you expect, or `settle` for the screen to stop changing. Both print the screen. Read every line, down to alignment, truncation, and the bottom line, which names the keys that work there. `apps/openlayer-tui/docs/keys.md` lists the bindings: `j`/`k` move, `Enter` opens, `i` writes in the composer and `Enter` sends, `y`/`n` answer an approval, `q` goes back, `:q` quits.
6. **Photograph (Rex only).** `shot "$h" out.png` switches the Rex app to the run for about two seconds, photographs the window, and puts the app back. Then Read the PNG.
7. **Stop.** `stop "$h"` ends the TUI and removes its terminal. `ls` lists live runs. Stop every run you started, including after a failure.

## The session journey

`apps/openlayer-tui/e2e/session-journey.ts` replays slice A on a devstack and checks the screen and the database. It signs the TUI in when its session file is missing, seeds a task with a session through the CLI (signing the CLI in the same way), follows the live text, approves the Bash call with `y`, queues a message while the agent runs and sends one when it is idle, and quits with `:q`. Then the web does the same steps on an identical task through agent-browser, and the script compares the two sessions' rows field by field, without ids, timestamps, and what the model wrote (ADR 0002). It prints `PASS` or the failing check with the last screen.

```sh
bun apps/openlayer-tui/e2e/session-journey.ts            # this checkout's stack
bun apps/openlayer-tui/e2e/session-journey.ts --keep     # leave tmux-journey up after a failure
```

It needs the stack's dev servers running with the test user's daemon credential (`devstack daemon-credential --email "$DEVSTACK_LOCAL_USER_EMAIL"`), and the test user in the root `.env`. Each run starts two short Haiku sessions on that daemon.

`apps/openlayer-tui/e2e/review-journey.ts` replays slice B the same way. On a session screen the TUI opens plan.md, comments on a block and on a range of two blocks (each seen pending, then confirmed), and sends them with `S` while the agent is idle. Then it starts a 30-second command, comments once more, and sends with `S` while the agent runs, so the comments are queued. The web does the same on a second task, and the script compares the comments, the messages that carried them, and the queued rows column by column, with ids and times masked. It saves the comparison and the last TUI screen and web page to `/tmp/tui-review-journey/`. Each run starts two short Haiku sessions. To debug it without starting sessions, pass `--reuse TUI_TASK,WEB_TASK`: two tasks that already have plan.md and one session each.

```sh
bun apps/openlayer-tui/e2e/review-journey.ts
```

`apps/openlayer-tui/e2e/launch-journey.ts` replays slice C the same way: `:new`, `F`, and `:new-session` in the TUI, then the same in the web. Each run starts six short Haiku sessions. To debug the web side alone, pass `--reuse-tui` the JSON a run prints after its TUI side.

```sh
bun apps/openlayer-tui/e2e/launch-journey.ts
```

## Gotchas

- Chrome keeps its own list of trusted certificates. If it refuses the stack's, set `AGENT_BROWSER_IGNORE_HTTPS_ERRORS=true`.

- Under tmux the TUI says images are off because a detached tmux has no outer terminal. Use Rex to see images.
- Under tmux, `S-Enter` reaches the TUI as `Enter`, because each run's tmux starts with its defaults. Use Rex to test shift+enter, or turn it on in the run's own server before the TUI starts.
- `shot` needs Remote Control turned on in the Rex app (Settings, General). Ask the user to turn it on; leave their settings as they are.
- A failed `wait` prints the last screen and exits 1. Read that screen before you retry with a longer `--timeout`.
