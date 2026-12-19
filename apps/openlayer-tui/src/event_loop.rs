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
//!
//! While the user's editor has the terminal, the loop reads no key and writes no byte; core
//! inputs and timers go on, so a session streams into the state the next frame shows.

use std::future::Future;
use std::io;
use std::pin::Pin;
use std::time::{Duration, Instant};

use crossterm::cursor::SetCursorStyle;
use crossterm::event::{Event, EventStream, KeyEvent, KeyEventKind, KeyModifiers};
use futures_util::StreamExt;
use openlayer_client::view::ArtifactId;
use openlayer_client::{DiscoveryError, Driver, Environment, Inbox, Input, SessionTarget};
use openlayer_tui_app::artifact::Viewer;
use openlayer_tui_app::keys::{Key, KeyCode, Layer};
use openlayer_tui_app::{
    App, Connection, EditorFault, Flow, Msg, Screen, TranscriptCursor, update,
};

use crate::clipboard::{self, Clipboard};
use crate::external_editor::{self, Editing};
use crate::pixels::Pixels;
use crate::pixels::samples::Frame;
use crate::terminal::{Capabilities, TerminalGuard, Tui, take_owed_replies};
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
    /// Restores the terminal when the loop ends, and lends it to the user's editor.
    pub guard: TerminalGuard,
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
        terminal,
        guard,
        mut view,
        environment,
        remember,
        mut timing,
        typed_input,
        capabilities,
    } = start;
    let mut shell = Shell::new(terminal, guard, &capabilities);
    let mut pixels = Pixels::new(&capabilities);
    let mut pumping = false;
    let mut marks = Marks::default();
    let mut link: Option<(Driver, Inbox)> = None;
    let mut connecting: Option<Connecting> = None;
    if replay(typed_input, &mut app, &mut shell, &mut pixels)? {
        return Ok(());
    }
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
            Some(event) = next_event(&mut shell.events) => {
                let Some(msg) = terminal_event(event?, &mut pixels) else { continue };
                let read = Instant::now();
                key_read = Some(read);
                step_key(&mut app, driver_of(&mut link), msg, read, &mut marks)
            }
            edited = edited(&mut shell.editing) => {
                shell.take_back(&mut app, driver_of(&mut link), &mut pixels)?;
                step(&mut app, driver_of(&mut link), Msg::Edited(edited))
            }
            connected = finished(&mut connecting) => {
                connecting = None;
                link = link_up(&mut app, &mut view, connected);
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
        let driver = driver_of(&mut link);
        if perform(flow, &mut app, driver, &mut shell, &mut pixels)? {
            timing.record_peak_memory(Process::Tui);
            return Ok(());
        }
        // After every update, like focus: what the screen shows now decides what it needs. A
        // key's demand is dated by the key, which starts the clock of a raster it brings back.
        let now = key_read.unwrap_or_else(Instant::now);
        want_pixels(&mut app, driver_of(&mut link), &mut pixels, Vec::new(), now);
        marks.observe_screen(&app);
        if shell.editing.is_some() {
            marks.live = None;
            pumping = false;
            continue;
        }
        if !app.dirty {
            marks.live = None;
            pumping = pump(&mut pixels, &mut shell.terminal, &mut app)?;
            continue;
        }
        draw_synchronized(&mut shell.terminal, shell.synchronized, |frame| {
            draw(frame, &mut view, &app, &mut pixels);
        })?;
        after_frame(&mut app, &mut view, &shell.guard)?;
        // The frame is written; uploads pumped after it belong to the frames that place them.
        let drawn = Instant::now();
        app.dirty = false;
        let rasters = pixels.frame_drawn();
        pumping = pump(&mut pixels, &mut shell.terminal, &mut app)?;
        marks.record(&mut timing, &app, key_read, drawn, rasters);
    }
}

/// What the frame just drawn leaves behind: where the transcript's items were, for the keys that
/// scroll it, and the cursor's shape in a message box.
fn after_frame(app: &mut App, view: &mut View, guard: &TerminalGuard) -> io::Result<()> {
    view.report_to(app);
    match view.inserting {
        Some(true) => guard.set_cursor_style(SetCursorStyle::SteadyBar),
        Some(false) => guard.set_cursor_style(SetCursorStyle::SteadyBlock),
        None => Ok(()),
    }
}

/// The terminal and the programs the loop runs beside it.
struct Shell {
    terminal: Tui,
    guard: TerminalGuard,
    /// `None` while the user's editor has the terminal.
    events: Option<EventStream>,
    editing: Option<Editing>,
    /// `None` where only the terminal itself reaches the user's clipboard, as over SSH.
    clipboard: Option<Clipboard>,
    /// Frames are wrapped in synchronized updates.
    synchronized: bool,
    inside_tmux: bool,
}

impl Shell {
    fn new(terminal: Tui, guard: TerminalGuard, capabilities: &Capabilities) -> Self {
        Self {
            terminal,
            guard,
            events: None,
            editing: None,
            clipboard: clipboard::Tool::find(variable, clipboard::installed)
                .and_then(Clipboard::new),
            synchronized: capabilities.synchronized_output,
            inside_tmux: capabilities.inside_tmux,
        }
    }

    /// Lends the terminal to the user's editor, opened on `text`. A fault leaves the terminal
    /// with the TUI.
    fn edit(
        &mut self,
        text: &str,
        app: &mut App,
        driver: Option<&mut Driver>,
        pixels: &mut Pixels,
    ) -> io::Result<Result<(), EditorFault>> {
        self.events = None;
        drop_read_ahead();
        let inside_tmux = self.inside_tmux;
        let owed = pixels.forget_terminal_images(inside_tmux);
        self.guard.suspend(|out| {
            if owed {
                take_owed_replies(out, inside_tmux);
            }
        })?;
        match Editing::start(external_editor::command(variable), text) {
            Ok(editing) => {
                self.guard.stop_on_exit(editing.stopper());
                self.editing = Some(editing);
                Ok(Ok(()))
            }
            Err(fault) => {
                self.take_back(app, driver, pixels)?;
                Ok(Err(fault))
            }
        }
    }

    /// Takes the terminal back after the editor: empty, and perhaps of another size.
    fn take_back(
        &mut self,
        app: &mut App,
        driver: Option<&mut Driver>,
        pixels: &mut Pixels,
    ) -> io::Result<()> {
        self.editing = None;
        self.guard.resume()?;
        let size = crate::terminal::blank(&mut self.terminal)?;
        if let Some(cell) = crate::terminal::cell_size_px() {
            pixels.set_cell(cell);
        }
        step(app, driver, Msg::Resize(size.width, size.height));
        self.events = Some(EventStream::new());
        Ok(())
    }
}

/// Handles the keys typed while the probe ran, then starts reading the input it read until now.
/// Returns whether one quit.
fn replay(
    typed: Vec<Event>,
    app: &mut App,
    shell: &mut Shell,
    pixels: &mut Pixels,
) -> io::Result<bool> {
    for msg in typed.into_iter().filter_map(translate) {
        let flow = step(app, None, msg);
        if perform(flow, app, None, shell, pixels)? {
            return Ok(true);
        }
        if shell.editing.is_some() {
            // The keys after the one that opened the editor were meant for the editor.
            return Ok(false);
        }
    }
    shell.events = Some(EventStream::new());
    Ok(false)
}

/// Performs `flow`, then whatever the updates that answer it ask for, so an answer reaches the
/// app before any later key. Returns whether to quit.
fn perform(
    mut flow: Flow,
    app: &mut App,
    mut driver: Option<&mut Driver>,
    shell: &mut Shell,
    pixels: &mut Pixels,
) -> io::Result<bool> {
    loop {
        flow = match flow {
            Flow::Continue => return Ok(false),
            Flow::Quit => return Ok(true),
            Flow::CopyToClipboard(text) => {
                copy_to_clipboard(shell.terminal.backend_mut(), &text)?;
                Flow::Continue
            }
            Flow::SetClipboard(text) => {
                match &shell.clipboard {
                    Some(clipboard) => clipboard.copy(text),
                    None => copy_to_clipboard(shell.terminal.backend_mut(), &text)?,
                }
                Flow::Continue
            }
            Flow::ReadClipboard => {
                let text = shell.clipboard.as_ref().and_then(Clipboard::paste);
                step(app, driver.as_deref_mut(), Msg::Clipboard(text))
            }
            Flow::EditExternally(text) => {
                match shell.edit(&text, app, driver.as_deref_mut(), pixels)? {
                    Ok(()) => Flow::Continue,
                    Err(fault) => step(app, driver.as_deref_mut(), Msg::Edited(Err(fault))),
                }
            }
        };
    }
}

/// crossterm's reader outlives its `EventStream`. This waits until the stream's thread lets go of
/// the terminal, and drops what the reader already holds, which would otherwise come out as keys
/// after the editor closes.
fn drop_read_ahead() {
    // The stream's end can make one poll return early with nothing.
    for _ in 0..2 {
        while crossterm::event::poll(Duration::from_millis(10)).unwrap_or(false) {
            let _ = crossterm::event::read();
        }
    }
}

fn variable(name: &str) -> Option<String> {
    std::env::var(name).ok()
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
type Connecting = Pin<Box<dyn Future<Output = Result<Connected, DiscoveryError>>>>;

struct Connected {
    link: (Driver, Inbox),
    /// The server was to be remembered and could not be.
    not_saved: bool,
}

fn connect(environment: &Environment, remember: bool) -> Connecting {
    let environment = environment.clone();
    Box::pin(async move {
        let link = Driver::connect(&environment).await?;
        let not_saved = remember && environment.remember().is_err();
        Ok(Connected { link, not_saved })
    })
}

fn link_up(
    app: &mut App,
    view: &mut View,
    connected: Result<Connected, DiscoveryError>,
) -> Option<(Driver, Inbox)> {
    app.dirty = true;
    match connected {
        Ok(Connected {
            link: (mut driver, inbox),
            not_saved,
        }) => {
            app.connection = Connection::Connected;
            view.app_origin = Some(driver.app_origin().to_string());
            drain_cmds(app, Some(&mut driver));
            if not_saved {
                step(app, Some(&mut driver), Msg::ServerNotSaved);
            }
            Some((driver, inbox))
        }
        Err(error) => {
            app.connection = Connection::Failed(error);
            None
        }
    }
}

async fn finished(connecting: &mut Option<Connecting>) -> Result<Connected, DiscoveryError> {
    match connecting {
        Some(connecting) => connecting.as_mut().await,
        None => std::future::pending().await,
    }
}

async fn next_event(events: &mut Option<EventStream>) -> Option<io::Result<Event>> {
    match events {
        Some(events) => events.next().await,
        None => std::future::pending().await,
    }
}

async fn edited(editing: &mut Option<Editing>) -> Result<String, EditorFault> {
    match editing {
        Some(editing) => editing.finished().await,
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
///
/// A terminal that reports modifiers apart sends keys the old encoding merged or never sent.
/// All but shift+enter are folded back, so a binding means the same key in every terminal.
fn key(event: KeyEvent) -> Option<Key> {
    // cmd+k belongs to the terminal or the system, and must not type a k.
    if event
        .modifiers
        .intersects(KeyModifiers::SUPER | KeyModifiers::HYPER | KeyModifiers::META)
    {
        return None;
    }
    let shift = event.modifiers.contains(KeyModifiers::SHIFT);
    let mut ctrl = event.modifiers.contains(KeyModifiers::CONTROL);
    let code = match event.code {
        crossterm::event::KeyCode::Char(c @ ('i' | 'm' | '[')) if ctrl => {
            ctrl = false;
            match c {
                'i' => KeyCode::Tab,
                'm' => KeyCode::Enter,
                _ => KeyCode::Esc,
            }
        }
        crossterm::event::KeyCode::Char(c) if ctrl => KeyCode::Char(c.to_ascii_lowercase()),
        crossterm::event::KeyCode::Char(c) if shift => KeyCode::Char(c.to_ascii_uppercase()),
        crossterm::event::KeyCode::Char(c) => KeyCode::Char(c),
        crossterm::event::KeyCode::Enter if shift => KeyCode::ShiftEnter,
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
    // shortcut: on a layout such as Russian, ctrl and a letter arrive as that layout's letter, where
    // the old encoding sent the Latin one; crossterm drops the base layout the protocol can add.
    let named = !matches!(code, KeyCode::Char(_));
    Some(Key {
        code,
        // The old encoding has no ctrl+enter, only enter.
        ctrl: ctrl && !named,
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
            Msg::Core(_)
            | Msg::Tick
            | Msg::EmbedSized { .. }
            | Msg::Edited(_)
            | Msg::ServerNotSaved
            | Msg::Clipboard(_) => Seen::Other,
        })
    }

    const SCENARIO: &str = "OPENLAYER_TUI_KEYS_SCENARIO";

    /// Reads `bytes` with crossterm in a child on a pseudo-terminal, as the loop does, and
    /// returns what the app gets up to a closing `~`.
    fn app_input(test: &str, bytes: &[u8]) -> String {
        let mut pty = crate::terminal::pty::Pty::open();
        let mut child = pty
            .run_test(test, SCENARIO, "keys")
            .spawn()
            .expect("a child");
        pty.wait_for("<ready>");
        pty.type_bytes(bytes);
        pty.type_bytes(b"~");
        assert!(pty.wait(&mut child).success(), "{}", pty.output());
        let output = pty.output();
        let seen = output.split("<ready>").nth(1).expect("ready");
        seen.split("<end>")
            .next()
            .expect("the end")
            .trim()
            .to_owned()
    }

    fn act_as_key_reader() -> bool {
        use std::io::Write as _;
        if std::env::var_os(SCENARIO).is_none() {
            return false;
        }
        crossterm::terminal::enable_raw_mode().expect("raw mode");
        let mut out = io::stdout();
        write!(out, "<ready>").expect("written");
        out.flush().expect("flushed");
        loop {
            let event = crossterm::event::read().expect("an event");
            match seen(event) {
                Some(Seen::Key(Key {
                    code: KeyCode::Char('~'),
                    ..
                })) => break,
                Some(Seen::Key(Key { code, ctrl, alt })) => {
                    let (ctrl, alt) = (
                        if ctrl { "ctrl-" } else { "" },
                        if alt { "alt-" } else { "" },
                    );
                    write!(out, "{ctrl}{alt}{code:?} ").expect("written");
                }
                Some(Seen::Paste(text)) => write!(out, "paste:{text:?} ").expect("written"),
                Some(Seen::Resize(..) | Seen::Other) => {}
                None => write!(out, "nothing ").expect("written"),
            }
        }
        write!(out, "<end>").expect("written");
        crossterm::terminal::disable_raw_mode().expect("cooked mode");
        true
    }

    #[test]
    fn every_key_means_the_same_however_the_terminal_encodes_it_but_for_shift_enter() {
        if act_as_key_reader() {
            return;
        }
        let test = "event_loop::tests::\
                    every_key_means_the_same_however_the_terminal_encodes_it_but_for_shift_enter";
        // Given the bytes Rex sent for each key, first plain and then with the kitty protocol
        // on, then the app gets the same key
        let cases: [(&str, &str, &str); 23] = [
            ("\r", "\r", "Enter"),
            ("\r", "\x1b[13;5u", "Enter"),
            ("\n", "\x1b[106;5u", "ctrl-Char('j')"),
            ("\x1b\r", "\x1b[13;3u", "alt-Enter"),
            ("\t", "\t", "Tab"),
            ("\x1b[Z", "\x1b[9;2u", "nothing"),
            ("\x7f", "\x7f", "Backspace"),
            ("\x7f", "\x1b[127;2u", "Backspace"),
            ("\x03", "\x1b[99;5u", "ctrl-Char('c')"),
            ("\x07", "\x1b[103;6u", "ctrl-Char('g')"),
            ("\x08", "\x1b[104;5u", "ctrl-Char('h')"),
            // Letters control has always merged with a named key
            ("\t", "\x1b[105;5u", "Tab"),
            ("\r", "\x1b[109;5u", "Enter"),
            ("G", "G", "Char('G')"),
            ("!", "!", "Char('!')"),
            (" ", " ", "Char(' ')"),
            ("\x1b[A", "\x1b[A", "Up"),
            ("\x1b[5~", "\x1b[5~", "PageUp"),
            ("\x1bx", "\x1b[120;3u", "alt-Char('x')"),
            ("\x1b[3~", "\x1b[3~", "nothing"),
            ("\x1bOP", "\x1b[P", "nothing"),
            (
                "\x1b[200~a\r\x1b[13;2u\x1b[201~",
                "\x1b[200~a\r\x1b[13;2u\x1b[201~",
                "paste:\"a\\r\\u{1b}[13;2u\"",
            ),
            ("\u{e9}", "\u{e9}", "Char('\u{e9}')"),
        ];
        let join = |of: fn(&(&'static str, &'static str, &'static str)) -> &'static str,
                    by: &str| {
            cases.iter().map(of).collect::<Vec<_>>().join(by)
        };
        let expected = join(|case| case.2, " ");
        assert_eq!(
            app_input(test, join(|case| case.0, "").as_bytes()),
            expected
        );
        assert_eq!(
            app_input(test, join(|case| case.1, "").as_bytes()),
            expected
        );
        // And shift+enter is its own key, escape and ctrl-[ are Esc, and cmd+j types no j
        assert_eq!(
            app_input(test, b"\x1b[13;2u\x1b[27u\x1b[91;5u\x1b[106;9u"),
            "ShiftEnter Esc Esc nothing"
        );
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
