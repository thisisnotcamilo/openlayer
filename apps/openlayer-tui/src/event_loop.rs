//! The loop: one thread owns the app; sources become messages; one pure update per message;
//! commands go to the driver; a frame is drawn when the screen changed.
//!
//! Wake sources, in priority order: terminal events, core inputs, and the earliest deadline.
//! Keys are handled first and drawn at once (keypress to frame). Core inputs are drained in a
//! burst of at most `INPUT_SLICE` before a frame, so a first load cannot starve the keys and
//! a stream of deltas costs one frame, not one per delta (live update to frame).

use std::io;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use openlayer_client::{Driver, Inbox};
use openlayer_tui_app::keys::Key;
use openlayer_tui_app::{App, Flow, Msg, update};

use crate::terminal::Tui;
use crate::timing::{Budget, Timing};
use crate::view;

/// The longest the loop applies queued inputs before it draws and reads keys again.
const INPUT_SLICE: Duration = Duration::from_millis(4);

pub async fn run(
    mut app: App,
    mut terminal: Tui,
    mut driver: Driver,
    mut inbox: Inbox,
    mut timing: Timing,
) -> io::Result<()> {
    let mut events = crossterm::event::EventStream::new();
    loop {
        for cmd in app.client.drain_cmds() {
            driver.run(cmd);
        }
        let deadline = app.next_deadline();
        let woke = Instant::now();
        let (msg, from_key) = tokio::select! {
            biased;
            Some(event) = events.next() => match translate(event?) {
                Some(msg) => (msg, true),
                None => continue,
            },
            Some(input) = inbox.recv() => (Msg::Core(input), false),
            () = sleep_until(deadline) => (Msg::Tick, false),
        };
        // TODO: remember the input's received_at for LiveToFrame before it is moved.
        if update(&mut app, msg, Instant::now()) == Flow::Quit {
            return Ok(());
        }
        let slice_end = Instant::now() + INPUT_SLICE;
        while Instant::now() < slice_end {
            let Some(input) = inbox.try_recv() else { break };
            if update(&mut app, Msg::Core(input), Instant::now()) == Flow::Quit {
                return Ok(());
            }
        }
        if app.dirty {
            terminal.draw(|frame| view::draw(frame, &app))?;
            app.dirty = false;
            if from_key {
                timing.record(Budget::KeyToFrame, woke, Instant::now());
            }
        }
    }
}

/// Terminal events to messages. The only place a crossterm type becomes an app type, so the
/// app crate never sees a terminal crate.
fn translate(event: crossterm::event::Event) -> Option<Msg> {
    // TODO: Key presses (not releases) -> Msg::Key(key(..)), Paste -> Msg::Paste,
    // Resize -> Msg::Resize, else None.
    let _ = (event, key as fn(crossterm::event::KeyEvent) -> Option<Key>);
    todo!()
}

/// Normalizes one crossterm key: shift is folded into the character, so `G` is `Char('G')`.
fn key(event: crossterm::event::KeyEvent) -> Option<Key> {
    let _ = event;
    todo!()
}

async fn sleep_until(deadline: Option<Instant>) {
    match deadline {
        Some(at) => tokio::time::sleep_until(at.into()).await,
        None => std::future::pending().await,
    }
}
