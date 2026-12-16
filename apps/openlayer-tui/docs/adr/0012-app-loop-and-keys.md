# 0012. The app loop: a pure update, derived focus, and one key table per layer

- **Status:** accepted (gate 2).
- **Carries over:** prototype ADR-59's seven key rules as the specification, ADR-15 (vim-style modal keys) and the `terminal/` module (probe, guard, replies).
- **Revises:** prototype ADR-24, ADR-50, ADR-54 and ADR-58 on how state and keys are modeled.

## Decision

**State.** `App { client, screen, home, overlay, keys, notice, now, size, dirty }` in `openlayer-tui-app`. `Screen` is `Home | Task(TaskScreen) | Session(SessionScreen)`. `SessionScreen.target` is the only session identity in the program. Drafts live in the screen they belong to.

**Update.** `update(&mut App, Msg, now) -> Flow` does no I/O and cannot, because the crate depends on neither tokio nor a terminal crate. Core effects go into the client's outbox and the loop drains them, so a handler cannot forget one. At the end of every update, `client.focus(focus_of(&app))` restates what the screen needs.

**Cancellation.** Leaving a screen changes `focus_of`, and the client stops every reader the new focus does not want, by `SubId`. Stale inputs from a stopped reader are dropped by generation. The device-login poll stops on `cancel_sign_in`. Posts are never cancelled, because a cancelled post has an unknown outcome. The session list's approvals come from `Focus::Task::approvals_of`, which is derived from the list cursor and declared in the focus, not subscribed as a side effect.

**Loop.** One main thread runs `select!` with bias: terminal input, then core inputs, then the earliest deadline. Keys draw at once. Core inputs are applied for at most 4 ms per wake before the next frame, so a first load cannot starve keys. The deadline is the minimum of the write timers and the next whole second while relative ages are on screen.

**Layers and keys.** `App::layer()` derives the one layer that receives a key from the auth state, the overlay and the screen: `SignIn`, `HomeList`, `HomeFilter`, `SessionList`, `Transcript`, `Composer`, `CommandLine`, `Help`, `ConfirmQuit`. It is never stored. Each layer has its own action enum and its own static table. `route_key` matches the layer exhaustively, with one table and one handler per arm. No table falls back to another, so a key cannot fall through to another layer. Each handler matches its action enum exhaustively, so a key bound where it does nothing cannot be written. A pending chord resets when the layer changes. `Esc`, `ctrl-c` and `:` are reserved for the mode layer (from candidate 1). The layer tables feed the help overlay, the `docs/keys.md` drift test and the ADR-59 rule tests.

**Views.** `view::draw(&mut Frame, &App)` only reads. Insta snapshots on `TestBackend` use the client's `fixtures` feature, which syncs rows through the real store.

## Why

About 12 of the prototype's 23 shell fixes were keys falling through `Mode x Place x SessionPane`, and the three session identities produced writes to the wrong session (`1c4ccc3`, `6d1aa99`, `108509f`). A derived layer with closed per-layer enums makes the first class unrepresentable, and one identity plus derived focus removes the second. Derived focus also removes "follow" and "unfollow" effects that a screen change could forget.
