//! The loop: one thread owns the app; sources become messages; one pure update per message;
//! commands go to the driver after every update; a frame is drawn when the screen changed.
//!
//! Wake sources, in priority order: terminal events, core inputs, and the earliest deadline.
//! Keys are handled first and drawn at once (keypress to frame). Core inputs are drained in a
//! burst of at most `INPUT_SLICE` before a frame, so a first load cannot starve the keys and
//! a stream of deltas costs one frame, not one per delta (live update to frame).

use std::io;
use std::time::{Duration, Instant};

use crossterm::event::{Event, KeyEvent, KeyEventKind, KeyModifiers};
use futures_util::StreamExt;
use openlayer_client::{Driver, Inbox, Input, SessionTarget};
use openlayer_tui_app::keys::{Key, KeyCode};
use openlayer_tui_app::{App, Flow, Msg, Screen, TranscriptCursor, update};

use crate::terminal::Tui;
use crate::timing::{Budget, Timing};
use crate::view::View;

/// The longest the loop applies queued inputs before it draws and reads keys again.
const INPUT_SLICE: Duration = Duration::from_millis(4);

/// Everything the loop takes over once the first frame is on screen.
pub struct Start {
    pub app: App,
    pub terminal: Tui,
    pub view: View,
    pub driver: Driver,
    pub inbox: Inbox,
    pub timing: Timing,
    /// Keys typed while the probe ran, handled before the first `EventStream` event.
    pub typed_input: Vec<Event>,
    /// Frames are wrapped in synchronized updates, so a terminal never shows half of one.
    pub synchronized: bool,
}

pub async fn run(start: Start) -> io::Result<()> {
    let Start {
        mut app,
        mut terminal,
        mut view,
        mut driver,
        mut inbox,
        mut timing,
        typed_input,
        synchronized,
    } = start;
    let mut marks = Marks::default();
    drain_cmds(&mut app, &mut driver);
    for event in typed_input {
        if let Some(msg) = translate(event)
            && step(&mut app, &mut driver, msg) == Flow::Quit
        {
            return Ok(());
        }
    }
    // Created only now: the probe read the same input until this point.
    let mut events = crossterm::event::EventStream::new();
    loop {
        let deadline = app.next_deadline();
        let mut key_read = None;
        let flow = tokio::select! {
            biased;
            Some(event) = events.next() => {
                let Some(msg) = translate(event?) else { continue };
                key_read = Some(Instant::now());
                step(&mut app, &mut driver, msg)
            }
            Some(input) = inbox.recv() => apply_burst(&mut app, &mut driver, &mut inbox, input, &mut marks),
            () = sleep_until(deadline) => step(&mut app, &mut driver, Msg::Tick),
        };
        if flow == Flow::Quit {
            return Ok(());
        }
        marks.observe_screen(&app);
        if !app.dirty {
            marks.live = None;
            continue;
        }
        if synchronized {
            crossterm::queue!(
                terminal.backend_mut(),
                crossterm::terminal::BeginSynchronizedUpdate
            )?;
        }
        terminal.draw(|frame| view.draw(frame, &app))?;
        if synchronized {
            crossterm::execute!(
                terminal.backend_mut(),
                crossterm::terminal::EndSynchronizedUpdate
            )?;
        }
        app.dirty = false;
        let drawn = Instant::now();
        if let Some(read) = key_read {
            timing.record(Budget::KeyToFrame, read, drawn);
        }
        if let Some(received) = marks.live.take() {
            timing.record(Budget::LiveToFrame, received, drawn);
        }
        if let Some(opened) = marks.readable(&app) {
            timing.record(Budget::SessionReadable, opened, drawn);
        }
    }
}

/// One update, then its commands to the driver, so no command waits for the next wake.
fn step(app: &mut App, driver: &mut Driver, msg: Msg) -> Flow {
    let flow = update(app, msg, Instant::now());
    drain_cmds(app, driver);
    flow
}

fn drain_cmds(app: &mut App, driver: &mut Driver) {
    for cmd in app.client.drain_cmds() {
        driver.run(cmd);
    }
}

/// Applies `first` and whatever else already waits, for at most `INPUT_SLICE`.
fn apply_burst(
    app: &mut App,
    driver: &mut Driver,
    inbox: &mut Inbox,
    first: Input,
    marks: &mut Marks,
) -> Flow {
    let slice_end = Instant::now() + INPUT_SLICE;
    let mut next = Some(first);
    while let Some(input) = next {
        if let Some(at) = input.received_at() {
            marks.live = Some(marks.live.map_or(at, |live| live.min(at)));
        }
        if step(app, driver, Msg::Core(input)) == Flow::Quit {
            return Flow::Quit;
        }
        next = if Instant::now() < slice_end {
            inbox.try_recv()
        } else {
            None
        };
    }
    Flow::Continue
}

/// What the next frame closes for the timing log.
#[derive(Default)]
struct Marks {
    /// The earliest arrival among inputs applied since the last frame.
    live: Option<Instant>,
    /// A session opened and not yet drawn with its loaded tail.
    opening: Option<(SessionTarget, Instant)>,
}

impl Marks {
    /// A session screen still `Entering` starts its timer once; leaving it drops the timer.
    fn observe_screen(&mut self, app: &App) {
        match &app.screen {
            Screen::Session(screen) if screen.cursor == TranscriptCursor::Entering => {
                if self
                    .opening
                    .as_ref()
                    .is_none_or(|(t, _)| t != &screen.target)
                {
                    self.opening = Some((screen.target.clone(), Instant::now()));
                }
            }
            Screen::Session(screen)
                if self
                    .opening
                    .as_ref()
                    .is_some_and(|(t, _)| t == &screen.target) => {}
            _ => self.opening = None,
        }
    }

    /// The open time, once, at the first frame after the session left `Entering`.
    fn readable(&mut self, app: &App) -> Option<Instant> {
        match &app.screen {
            Screen::Session(screen) if screen.cursor != TranscriptCursor::Entering => {
                self.opening.take().map(|(_, at)| at)
            }
            _ => None,
        }
    }
}

/// Terminal events to messages. The only place a crossterm type becomes an app type, so the
/// app crate never sees a terminal crate.
fn translate(event: Event) -> Option<Msg> {
    match event {
        Event::Key(event) if event.kind != KeyEventKind::Release => key(event).map(Msg::Key),
        Event::Paste(text) => Some(Msg::Paste(text)),
        Event::Resize(width, height) => Some(Msg::Resize(width, height)),
        Event::Key(_) | Event::FocusGained | Event::FocusLost | Event::Mouse(_) => None,
    }
}

/// Normalizes one crossterm key: shift is folded into the character, so `G` is `Char('G')`.
/// Keys no layer binds (function keys, Home, End, Delete) are dropped here.
fn key(event: KeyEvent) -> Option<Key> {
    let shift = event.modifiers.contains(KeyModifiers::SHIFT);
    let code = match event.code {
        crossterm::event::KeyCode::Char(c) if shift => KeyCode::Char(c.to_ascii_uppercase()),
        crossterm::event::KeyCode::Char(c) => KeyCode::Char(c),
        crossterm::event::KeyCode::Enter => KeyCode::Enter,
        crossterm::event::KeyCode::Esc => KeyCode::Esc,
        crossterm::event::KeyCode::Backspace => KeyCode::Backspace,
        crossterm::event::KeyCode::Tab => KeyCode::Tab,
        crossterm::event::KeyCode::Up => KeyCode::Up,
        crossterm::event::KeyCode::Down => KeyCode::Down,
        crossterm::event::KeyCode::Left => KeyCode::Left,
        crossterm::event::KeyCode::Right => KeyCode::Right,
        crossterm::event::KeyCode::PageUp => KeyCode::PageUp,
        crossterm::event::KeyCode::PageDown => KeyCode::PageDown,
        _ => return None,
    };
    Some(Key {
        code,
        ctrl: event.modifiers.contains(KeyModifiers::CONTROL),
        alt: event.modifiers.contains(KeyModifiers::ALT),
    })
}

async fn sleep_until(deadline: Option<Instant>) {
    match deadline {
        Some(at) => tokio::time::sleep_until(at.into()).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use crossterm::event::{KeyEventState, MouseEvent, MouseEventKind};

    use super::*;

    fn press(code: crossterm::event::KeyCode, modifiers: KeyModifiers) -> Event {
        Event::Key(KeyEvent::new(code, modifiers))
    }

    fn app_key(code: KeyCode, ctrl: bool, alt: bool) -> Key {
        Key { code, ctrl, alt }
    }

    /// `Msg` has no `Debug` or `PartialEq` (a core input may carry a session), so the table
    /// compares this projection.
    #[derive(Debug, PartialEq)]
    enum Seen {
        Key(Key),
        Paste(String),
        Resize(u16, u16),
        Other,
    }

    fn seen(event: Event) -> Option<Seen> {
        translate(event).map(|msg| match msg {
            Msg::Key(key) => Seen::Key(key),
            Msg::Paste(text) => Seen::Paste(text),
            Msg::Resize(width, height) => Seen::Resize(width, height),
            Msg::Core(_) | Msg::Tick => Seen::Other,
        })
    }

    #[test]
    fn terminal_events_translate_to_app_messages() {
        use crossterm::event::KeyCode as C;
        let none = KeyModifiers::NONE;
        let shift = KeyModifiers::SHIFT;
        let ctrl = KeyModifiers::CONTROL;
        let release = Event::Key(KeyEvent {
            code: C::Char('j'),
            modifiers: none,
            kind: KeyEventKind::Release,
            state: KeyEventState::NONE,
        });
        let repeat = Event::Key(KeyEvent {
            code: C::Char('j'),
            modifiers: none,
            kind: KeyEventKind::Repeat,
            state: KeyEventState::NONE,
        });
        let mouse = Event::Mouse(MouseEvent {
            kind: MouseEventKind::ScrollDown,
            column: 0,
            row: 0,
            modifiers: none,
        });
        let cases = [
            (
                press(C::Char('j'), none),
                Some(Seen::Key(app_key(KeyCode::Char('j'), false, false))),
            ),
            // Given a terminal that reports shift with a lowercase letter, then it is the capital
            (
                press(C::Char('g'), shift),
                Some(Seen::Key(app_key(KeyCode::Char('G'), false, false))),
            ),
            (
                press(C::Char('G'), shift),
                Some(Seen::Key(app_key(KeyCode::Char('G'), false, false))),
            ),
            (
                press(C::Char('?'), shift),
                Some(Seen::Key(app_key(KeyCode::Char('?'), false, false))),
            ),
            (
                press(C::Char('c'), ctrl),
                Some(Seen::Key(app_key(KeyCode::Char('c'), true, false))),
            ),
            (
                press(C::Char('d'), ctrl),
                Some(Seen::Key(app_key(KeyCode::Char('d'), true, false))),
            ),
            (
                press(C::Char('x'), KeyModifiers::ALT),
                Some(Seen::Key(app_key(KeyCode::Char('x'), false, true))),
            ),
            (
                press(C::Enter, none),
                Some(Seen::Key(app_key(KeyCode::Enter, false, false))),
            ),
            (
                press(C::Esc, none),
                Some(Seen::Key(app_key(KeyCode::Esc, false, false))),
            ),
            (
                press(C::PageDown, none),
                Some(Seen::Key(app_key(KeyCode::PageDown, false, false))),
            ),
            (
                repeat,
                Some(Seen::Key(app_key(KeyCode::Char('j'), false, false))),
            ),
            (release, None),
            (press(C::F(1), none), None),
            (press(C::F(12), shift), None),
            (press(C::Home, none), None),
            (press(C::BackTab, shift), None),
            (
                Event::Paste("line one\nline two".to_owned()),
                Some(Seen::Paste("line one\nline two".to_owned())),
            ),
            (Event::Resize(120, 40), Some(Seen::Resize(120, 40))),
            (Event::FocusGained, None),
            (mouse, None),
        ];
        for (event, expected) in cases {
            let label = format!("{event:?}");
            assert_eq!(seen(event), expected, "for {label}");
        }
    }
}
