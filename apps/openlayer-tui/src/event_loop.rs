//! The loop: one thread owns the app; sources become messages; one pure update per message;
//! commands go to the driver after every update; a frame is drawn when the screen changed.
//!
//! The driver exists only once its origins are known: a server's come from its discovery
//! document, read here after the first frame (ADR 0014). Until then keys still work and the
//! client's commands wait in its outbox.
//!
//! Wake sources, in priority order: terminal events, core inputs, the render worker's replies,
//! and the earliest deadline. Keys are handled first and drawn at once (keypress to frame).
//! Core inputs are drained in a burst of at most `INPUT_SLICE` before a frame, so a first load
//! cannot starve the keys and a stream of deltas costs one frame, not one per delta (live
//! update to frame).
//!
//! Pixels are derived like focus (ADR 0015): after every update the app's `PixelDemand` goes
//! to `Pixels::want`, and the sizes it learns come back as `Msg::EmbedSized`. Kitty replies
//! are taken out of the input before keys are translated, and uploads are pumped between
//! frames under a byte budget.

use std::future::Future;
use std::io;
use std::pin::Pin;
use std::time::{Duration, Instant};

use crossterm::event::{Event, KeyEvent, KeyEventKind, KeyModifiers};
use futures_util::StreamExt;
use openlayer_client::view::ArtifactId;
use openlayer_client::{DiscoveryError, Driver, Environment, Inbox, Input, SessionTarget};
use openlayer_tui_app::artifact::Viewer;
use openlayer_tui_app::keys::{Key, KeyCode, Layer};
use openlayer_tui_app::{App, Connection, Flow, Msg, Screen, TranscriptCursor, update};

use crate::pixels::Pixels;
use crate::pixels::samples::Frame;
use crate::terminal::{Capabilities, Tui};
use crate::timing::{Budget, Process, Timing};
use crate::view::View;

/// The longest the loop applies queued inputs before it draws and reads keys again.
const INPUT_SLICE: Duration = Duration::from_millis(4);
/// Upload bytes written in one gap between frames, so a large slice never holds a key back.
const PUMP_BUDGET: usize = 64 * 1024;

/// Everything the loop takes over once the first frame is on screen.
pub struct Start {
    pub app: App,
    pub terminal: Tui,
    pub view: View,
    pub environment: Environment,
    /// The server came from `--server`: once its discovery passes, a bare start opens it.
    pub remember: bool,
    pub timing: Timing,
    /// Keys typed while the probe ran, handled before the first `EventStream` event.
    pub typed_input: Vec<Event>,
    /// What the probe found: synchronized updates wrap each frame, so a terminal never shows
    /// half of one; kitty graphics decide whether a render worker ever starts.
    pub capabilities: Capabilities,
}

pub async fn run(start: Start) -> io::Result<()> {
    let Start {
        mut app,
        mut terminal,
        mut view,
        environment,
        remember,
        mut timing,
        typed_input,
        capabilities,
    } = start;
    let synchronized = capabilities.synchronized_output;
    let mut pixels = Pixels::new(&capabilities);
    let mut pumping = false;
    let mut marks = Marks::default();
    let mut link: Option<(Driver, Inbox)> = None;
    let mut connecting: Option<Connecting> = None;
    for event in typed_input {
        if let Some(msg) = translate(event)
            && step(&mut app, None, msg) == Flow::Quit
        {
            return Ok(());
        }
    }
    // Created only now: the probe read the same input until this point.
    let mut events = crossterm::event::EventStream::new();
    want_pixels(&mut app, None, &mut pixels, Vec::new(), Instant::now());
    loop {
        if link.is_none() && connecting.is_none() && app.connection == Connection::Connecting {
            connecting = Some(connect(&environment, remember));
        }
        let deadlines = [app.next_deadline(), pixels.next_deadline()];
        // Pending uploads wake the loop at once; `biased` still reads keys first.
        let pump_now = pumping.then(Instant::now);
        let deadline = deadlines.into_iter().chain([pump_now]).flatten().min();
        let mut key_read = None;
        let flow = tokio::select! {
            biased;
            Some(event) = events.next() => {
                let Some(msg) = terminal_event(event?, &mut pixels) else { continue };
                let read = Instant::now();
                key_read = Some(read);
                step_key(&mut app, driver_of(&mut link), msg, read, &mut marks)
            }
            connected = finished(&mut connecting) => {
                connecting = None;
                app.dirty = true;
                match connected {
                    Ok((mut driver, inbox)) => {
                        app.connection = Connection::Connected;
                        view.app_origin = Some(driver.app_origin().to_string());
                        drain_cmds(&mut app, Some(&mut driver));
                        link = Some((driver, inbox));
                    }
                    Err(error) => app.connection = Connection::Failed(error),
                }
                Flow::Continue
            }
            Some(input) = recv(&mut link) => match link.as_mut() {
                Some((driver, inbox)) => apply_burst(&mut app, driver, inbox, input, &mut marks),
                None => Flow::Continue,
            },
            event = pixels.next() => {
                let now = Instant::now();
                let sizes = pixels.apply(event, now);
                want_pixels(&mut app, driver_of(&mut link), &mut pixels, sizes, now)
            }
            () = sleep_until(deadline) => {
                deadline_passed(&mut app, driver_of(&mut link), &mut pixels, deadlines)
            }
        };
        match flow {
            Flow::Quit => {
                timing.record_peak_memory(Process::Tui);
                return Ok(());
            }
            Flow::CopyToClipboard(text) => copy_to_clipboard(terminal.backend_mut(), &text)?,
            Flow::Continue => {}
        }
        // After every update, like focus: what the screen shows now decides what it needs. A
        // key's demand is dated by the key, which starts the clock of a raster it brings back.
        let now = key_read.unwrap_or_else(Instant::now);
        want_pixels(&mut app, driver_of(&mut link), &mut pixels, Vec::new(), now);
        marks.observe_screen(&app);
        if !app.dirty {
            marks.live = None;
            pumping = pump(&mut pixels, &mut terminal, &mut app)?;
            continue;
        }
        draw_synchronized(&mut terminal, synchronized, |frame| {
            draw(frame, &mut view, &app, &mut pixels);
        })?;
        // The frame is written; uploads pumped after it belong to the frames that place them.
        let drawn = Instant::now();
        app.dirty = false;
        let rasters = pixels.frame_drawn();
        pumping = pump(&mut pixels, &mut terminal, &mut app)?;
        marks.record(&mut timing, &app, key_read, drawn, rasters);
    }
}

/// One key's update, noting what its frame will close: a document it moved, an artifact it
/// opened from the list.
fn step_key(
    app: &mut App,
    driver: Option<&mut Driver>,
    msg: Msg,
    read: Instant,
    marks: &mut Marks,
) -> Flow {
    let layer = app.layer();
    let position = viewer_of(app).map(|viewer| (viewer.top, viewer.cursor));
    let flow = step(app, driver, msg);
    let viewer = viewer_of(app);
    marks.scrolled = layer == Layer::Document
        && position.is_some()
        && viewer.map(|viewer| (viewer.top, viewer.cursor)) != position;
    if layer == Layer::ArtifactList
        && let Some(viewer) = viewer
    {
        marks.artifact = Some((viewer.artifact.clone(), read));
    }
    flow
}

/// Sends upload chunks between frames. A finished upload is owed a frame, so the screen is
/// marked dirty and the loop comes around at once to draw it: nothing else may wake it, since
/// the terminal's `OK` is taken out of the input before it reaches the update. Returns whether
/// the loop must come around at once.
fn pump(pixels: &mut Pixels, terminal: &mut Tui, app: &mut App) -> io::Result<bool> {
    let more = pixels.pump(terminal.backend_mut(), PUMP_BUDGET)?;
    let uploaded = pixels.take_redraw();
    app.dirty |= uploaded;
    Ok(more || uploaded)
}

/// The artifact viewer of the screen, if one is open.
fn viewer_of(app: &App) -> Option<&Viewer> {
    match &app.screen {
        Screen::Session(screen) => screen.artifacts.viewer(),
        Screen::Task(screen) => screen.artifacts.viewer(),
        Screen::Home => None,
    }
}

fn driver_of(link: &mut Option<(Driver, Inbox)>) -> Option<&mut Driver> {
    link.as_mut().map(|(driver, _)| driver)
}

/// A frame wrapped in a synchronized update when the terminal has them, so it never shows
/// half of one.
fn draw_synchronized(
    terminal: &mut Tui,
    synchronized: bool,
    render: impl FnOnce(&mut ratatui::Frame<'_>),
) -> io::Result<()> {
    if synchronized {
        crossterm::queue!(
            terminal.backend_mut(),
            crossterm::terminal::BeginSynchronizedUpdate
        )?;
    }
    terminal.draw(render)?;
    if synchronized {
        crossterm::execute!(
            terminal.backend_mut(),
            crossterm::terminal::EndSynchronizedUpdate
        )?;
    }
    Ok(())
}

/// The loop slept until `[app, pixels]`'s earliest deadline: whichever passed runs its timers,
/// then the demand is restated, since a timer can change it.
fn deadline_passed(
    app: &mut App,
    mut driver: Option<&mut Driver>,
    pixels: &mut Pixels,
    [app_deadline, pixel_deadline]: [Option<Instant>; 2],
) -> Flow {
    let now = Instant::now();
    let due = |deadline: Option<Instant>| deadline.is_some_and(|at| at <= now);
    let sizes = if due(pixel_deadline) {
        pixels.tick(now)
    } else {
        Vec::new()
    };
    if due(app_deadline) {
        let flow = step(app, driver.as_deref_mut(), Msg::Tick);
        if flow != Flow::Continue {
            return flow;
        }
    }
    want_pixels(app, driver, pixels, sizes, now)
}

/// One frame: the view, then the pixels of every embed it drew, over the view's boxes.
pub(crate) fn draw(
    frame: &mut ratatui::Frame<'_>,
    view: &mut View,
    app: &App,
    pixels: &mut Pixels,
) {
    view.draw(frame, app);
    for placement in &view.placements {
        pixels.place(
            &placement.key,
            placement.area,
            placement.row_offset,
            frame.buffer_mut(),
        );
    }
}

/// Puts `text` on the terminal's clipboard with OSC 52. Inside tmux the sequence goes to tmux,
/// which forwards it when `set-clipboard` allows; the notice says so, as the TUI cannot read it.
fn copy_to_clipboard(out: &mut impl io::Write, text: &str) -> io::Result<()> {
    use base64::Engine as _;
    let encoded = base64::engine::general_purpose::STANDARD.encode(text);
    write!(out, "\x1b]52;c;{encoded}\x07")?;
    out.flush()
}

/// Discovery and the driver it builds, polled by the loop beside the keys.
type Connecting = Pin<Box<dyn Future<Output = Result<(Driver, Inbox), DiscoveryError>>>>;

fn connect(environment: &Environment, remember: bool) -> Connecting {
    let environment = environment.clone();
    Box::pin(async move {
        let connected = Driver::connect(&environment).await?;
        if remember {
            // Failing to save the default costs only a --server on the next start.
            let _ = environment.remember();
        }
        Ok(connected)
    })
}

async fn finished(connecting: &mut Option<Connecting>) -> Result<(Driver, Inbox), DiscoveryError> {
    match connecting {
        Some(connecting) => connecting.as_mut().await,
        None => std::future::pending().await,
    }
}

async fn recv(link: &mut Option<(Driver, Inbox)>) -> Option<Input> {
    match link {
        Some((_, inbox)) => inbox.recv().await,
        None => std::future::pending().await,
    }
}

/// Hands the app's pixel demand to `Pixels` and the sizes it learns back to the app, until
/// they settle: a size changes the layout, which can change the demand. Each size is
/// reported once, so this ends.
fn want_pixels(
    app: &mut App,
    mut driver: Option<&mut Driver>,
    pixels: &mut Pixels,
    mut sizes: Vec<(openlayer_tui_app::EmbedKey, openlayer_tui_app::EmbedSize)>,
    now: Instant,
) -> Flow {
    loop {
        sizes.extend(pixels.want(&app.pixel_demand(), now));
        if sizes.is_empty() {
            return Flow::Continue;
        }
        for (key, size) in sizes.drain(..) {
            step(app, driver.as_deref_mut(), Msg::EmbedSized { key, size });
        }
    }
}

/// One update, then its commands to the driver, so no command waits for the next wake. With
/// no driver yet, the commands wait in the client's outbox.
fn step(app: &mut App, driver: Option<&mut Driver>, msg: Msg) -> Flow {
    let flow = update(app, msg, Instant::now());
    drain_cmds(app, driver);
    flow
}

fn drain_cmds(app: &mut App, driver: Option<&mut Driver>) {
    if let Some(driver) = driver {
        for cmd in app.client.drain_cmds() {
            driver.run(cmd);
        }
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
        if step(app, Some(&mut *driver), Msg::Core(input)) == Flow::Quit {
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
    /// An artifact opened from the list and not yet drawn with its layout.
    artifact: Option<(ArtifactId, Instant)>,
    /// The last key moved the open document: its frame is a scroll frame if every raster on
    /// it is resident.
    scrolled: bool,
}

impl Marks {
    /// Closes, at the frame drawn at `drawn`, the budgets this frame ends.
    fn record(
        &mut self,
        timing: &mut Timing,
        app: &App,
        key_read: Option<Instant>,
        drawn: Instant,
        rasters: Frame,
    ) {
        if let Some(read) = key_read {
            timing.record(Budget::KeyToFrame, read, drawn);
            if std::mem::take(&mut self.scrolled) && rasters.resident {
                timing.record(Budget::ScrollFrame, read, drawn);
            }
        }
        for (budget, from) in rasters.samples {
            timing.record(budget, from, drawn);
        }
        if let Some(received) = self.live.take() {
            timing.record(Budget::LiveToFrame, received, drawn);
        }
        if let Some(opened) = self.readable(app) {
            timing.record(Budget::SessionReadable, opened, drawn);
        }
        if let Some((artifact, opened)) = self.artifact.take() {
            match viewer_of(app) {
                Some(viewer) if viewer.artifact == artifact && viewer.layout().is_some() => {
                    timing.record(Budget::OpenArtifact, opened, drawn);
                }
                Some(viewer) if viewer.artifact == artifact => {
                    self.artifact = Some((artifact, opened));
                }
                _ => {}
            }
        }
    }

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

/// One terminal event as the update's message. `pixels` first takes what is its own: kitty
/// replies, and the cell size of a resized terminal.
fn terminal_event(event: Event, pixels: &mut Pixels) -> Option<Msg> {
    if pixels.intercept(&event) {
        return None;
    }
    if matches!(event, Event::Resize(..))
        && let Some(cell) = crate::terminal::cell_size_px()
    {
        pixels.set_cell(cell);
    }
    translate(event)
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

/// A deadline already due yields once instead of arming a timer: tokio rounds timers up to the
/// next millisecond, which put over 1 ms between the 64 KB bursts of a pending upload.
async fn sleep_until(deadline: Option<Instant>) {
    match deadline {
        Some(at) if at <= Instant::now() => tokio::task::yield_now().await,
        Some(at) => tokio::time::sleep_until(at.into()).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use crossterm::event::{KeyEventState, MouseEvent, MouseEventKind};

    use super::*;

    #[test]
    fn a_copy_is_one_osc_52_sequence_with_the_text_in_base64() {
        // Given the exported comments, when they are copied, then the terminal gets one OSC 52
        // to the clipboard selection, terminated by BEL
        let mut out = Vec::new();
        copy_to_clipboard(&mut out, "<comments>hi</comments>").expect("written");
        assert_eq!(
            String::from_utf8(out).expect("ascii"),
            "\x1b]52;c;PGNvbW1lbnRzPmhpPC9jb21tZW50cz4=\x07"
        );
    }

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
            Msg::Core(_) | Msg::Tick | Msg::EmbedSized { .. } => Seen::Other,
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
