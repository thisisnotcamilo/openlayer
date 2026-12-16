//! The TUI's state and its pure update (ADR 0012).
//!
//! `update` takes the state, one message, and the time, and does no I/O. It cannot: this
//! crate depends on neither tokio nor a terminal crate. Core effects go to the client's
//! outbox; the loop drains it into the driver. The shell's own effects are the [`Flow`] it
//! returns. After every message, `update` restates the focus from the screen
//! ([`focus_of`]), so the screen is the only place a session identity lives: the client's
//! running readers are derived from it, and every write takes its target from it.

mod home;
pub mod keys;
mod overlay;
mod session;
mod task;
#[cfg(test)]
mod tests;

use std::time::{Duration, Instant};

use openlayer_client::view::{Health, ScopeMode, TaskScope};
use openlayer_client::{AuthState, DiscoveryError, Focus, Settled, TaskId};

use openlayer_client::{Client, Input, Submitted};

pub use home::HomeState;
use keys::{DisconnectedAction, Feed, Key, KeySeq, Layer, ModeKey, SignInAction};
pub use overlay::{Interrupting, Overlay};
pub use session::{Composer, SessionMode, SessionScreen, TranscriptCursor};
pub use task::TaskScreen;

/// What the user is on. One variant at a time; each carries what that screen needs and
/// nothing about another screen.
#[derive(Debug)]
pub enum Screen {
    Home,
    Task(TaskScreen),
    Session(SessionScreen),
}

/// Whether the loop has a driver. A server's origins come from its discovery document after
/// the first frame (ADR 0014); until then the client's commands wait in its outbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Connection {
    /// Discovery runs, or is about to: the loop starts it whenever it sees this without a
    /// driver.
    Connecting,
    Connected,
    Failed(DiscoveryError),
}

/// Everything the TUI knows.
pub struct App {
    pub client: Client,
    pub connection: Connection,
    pub screen: Screen,
    /// Home's scope, cursor, and filter survive visits to a task.
    pub home: HomeState,
    pub overlay: Option<Overlay>,
    pub keys: KeySeq,
    /// The bottom line: what the last action did, or why it did nothing, until it expires.
    notice: Option<(Notice, Instant)>,
    pub now: Instant,
    pub size: (u16, u16),
    /// The screen changed since the last frame.
    pub dirty: bool,
}

/// One message into `update`. No `Debug`: a core input may carry a new session.
pub enum Msg {
    Key(Key),
    /// A bracketed paste, delivered whole to an editor layer and dropped elsewhere.
    Paste(String),
    Resize(u16, u16),
    Core(Input),
    /// A deadline passed: a write timer, or the one-second tick while relative ages show.
    Tick,
}

/// What the loop does after an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flow {
    Continue,
    Quit,
}

/// How long a notice covers the key hints: sonner's default toast lifetime
/// (`TOAST_LIFETIME = 4000`), which the web's comparable toasts use, such as "Could not remove
/// queued message" (SessionQueuedMessages.tsx:64) and "Could not approve the tool call"
/// (useEventRowApprovalHandlers.ts:25).
pub const NOTICE_LIFETIME: Duration = Duration::from_secs(4);

/// The bottom line's content. Typed, so the copy lives in one view module.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notice {
    /// A key bound nowhere in this layer.
    Unbound {
        key: Key,
        layer: Layer,
    },
    /// `q` on the session list: `:q to quit` (ADR-41).
    QuitHint,
    Settled(Settled),
    /// An unknown `:` command.
    UnknownCommand(String),
    /// A submit or an answer the client refused, with why.
    Refused(Refused),
}

/// Why an action did nothing, for the copy module.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    Submit(openlayer_client::SubmitRefused),
    Answer(openlayer_client::AnswerRefused),
    /// `y`, `n`, or `Y` with no approval waiting.
    NothingWaits,
    /// On the session list, the cursor's approvals have not loaded: open the session.
    OpenTheSession,
    /// A remove or send-now of a message that is no longer queued.
    Queued(openlayer_client::QueuedRefused),
    /// `dd` with the cursor off the queue.
    NoQueuedMessage,
    /// `I` while the agent is not working.
    NothingToInterrupt,
}

impl App {
    pub fn new(client: Client, screen: Screen, home: HomeState, now: Instant) -> Self {
        Self {
            client,
            connection: Connection::Connecting,
            screen,
            home,
            overlay: None,
            keys: KeySeq::default(),
            notice: None,
            now,
            size: (80, 24),
            dirty: true,
        }
    }

    pub fn notice(&self) -> Option<&Notice> {
        self.notice.as_ref().map(|(notice, _)| notice)
    }

    /// Shows `notice` on the bottom line for [`NOTICE_LIFETIME`], over the key hints.
    fn notify(&mut self, notice: Notice) {
        self.notice = Some((notice, self.now + NOTICE_LIFETIME));
    }

    /// The one layer that receives keys, derived from state on every key. Never stored.
    pub fn layer(&self) -> Layer {
        if matches!(self.connection, Connection::Failed(_)) {
            return Layer::Disconnected;
        }
        if !matches!(self.client.auth(), AuthState::SignedIn) {
            return Layer::SignIn;
        }
        match (&self.overlay, &self.screen) {
            (Some(overlay), _) => overlay.layer(),
            (None, Screen::Home) if self.home.filter_editing() => Layer::HomeFilter,
            (None, Screen::Home) => Layer::HomeList,
            (None, Screen::Task(_)) => Layer::SessionList,
            (None, Screen::Session(screen)) => screen.layer(),
        }
    }

    /// When the loop must wake without input: the client's timers, and the next whole
    /// second while the screen shows relative ages.
    pub fn next_deadline(&self) -> Option<Instant> {
        let ages = matches!(self.screen, Screen::Home | Screen::Task(_))
            .then(|| self.now + Duration::from_secs(1));
        let notice = self.notice.as_ref().map(|(_, until)| *until);
        self.client
            .next_deadline()
            .into_iter()
            .chain(ages)
            .chain(notice)
            .min()
    }

    /// Rows a screenful moves (`ctrl-d` moves half): the terminal less the status lines.
    fn page(&self) -> usize {
        usize::from(self.size.1.saturating_sub(2)).max(1)
    }
}

/// The single update. Pure: the time comes in, effects go out through the client's outbox
/// and the returned `Flow`.
pub fn update(app: &mut App, msg: Msg, now: Instant) -> Flow {
    app.now = now;
    if app.notice.as_ref().is_some_and(|(_, until)| now >= *until) {
        app.notice = None;
        app.dirty = true;
    }
    let flow = match msg {
        Msg::Key(key) => route_key(app, key),
        Msg::Paste(text) => {
            paste(app, &text);
            Flow::Continue
        }
        Msg::Resize(width, height) => {
            app.size = (width, height);
            app.dirty = true;
            Flow::Continue
        }
        Msg::Core(input) => {
            let applied = app.client.apply(input, now);
            on_settled(app, applied.settled);
            app.dirty |= applied.dirty;
            Flow::Continue
        }
        Msg::Tick => {
            let applied = app.client.tick(now);
            on_settled(app, applied.settled);
            app.dirty = true;
            Flow::Continue
        }
    };
    follow_entry(app);
    let focus = focus_of(app);
    app.client.focus(focus);
    flow
}

/// The focus the screen implies. The only caller of `Client::focus`.
pub fn focus_of(app: &App) -> Focus {
    match &app.screen {
        Screen::Home => Focus::Home(app.home.scope.clone()),
        Screen::Task(screen) => Focus::Task {
            task: screen.task.clone(),
            approvals_of: screen.cursor_session_needing_approval(&app.client),
        },
        Screen::Session(screen) => Focus::Session(screen.target.clone()),
    }
}

/// One key to exactly one handler: the mode layer for `Esc`, `ctrl-c`, and `:`, else the
/// current layer's own table.
///
/// Each arm pairs one layer with its own table and its own handler; the compiler checks the
/// match is exhaustive over `Layer`, and each handler is exhaustive over its action enum.
fn route_key(app: &mut App, key: Key) -> Flow {
    app.dirty = true;
    let layer = app.layer();
    if let Some(mode) = ModeKey::of(key)
        && let Some(flow) = mode_key(app, layer, mode)
    {
        app.keys.reset();
        return flow;
    }
    macro_rules! dispatch {
        ($table:expr, |$action:ident, $count:ident| $handle:expr) => {
            match app.keys.feed(&$table, key) {
                Feed::Act {
                    action: $action,
                    count: $count,
                } => $handle,
                Feed::Pending => Flow::Continue,
                Feed::Unbound(key) => {
                    app.notify(Notice::Unbound { key, layer });
                    Flow::Continue
                }
            }
        };
    }
    match layer {
        Layer::Disconnected => dispatch!(keys::DISCONNECTED_KEYS, |a, _n| reconnect(app, a)),
        Layer::SignIn => dispatch!(keys::SIGN_IN_KEYS, |a, _n| sign_in(app, a)),
        Layer::HomeList => dispatch!(keys::HOME_KEYS, |a, n| home::list(app, a, n)),
        Layer::HomeFilter => dispatch!(keys::HOME_FILTER_KEYS, |a, _n| home::filter(app, a)),
        Layer::SessionList => dispatch!(keys::SESSION_LIST_KEYS, |a, n| task::list(app, a, n)),
        Layer::Transcript => {
            dispatch!(keys::TRANSCRIPT_KEYS, |a, n| session::transcript(app, a, n))
        }
        Layer::Composer => dispatch!(keys::COMPOSER_KEYS, |a, _n| session::composer(app, a)),
        Layer::CommandLine => {
            dispatch!(keys::COMMAND_LINE_KEYS, |a, _n| overlay::command_line(
                app, a
            ))
        }
        Layer::Help => dispatch!(keys::HELP_KEYS, |a, n| overlay::help(app, a, n)),
        Layer::ConfirmQuit => dispatch!(keys::CONFIRM_KEYS, |a, _n| overlay::confirm(app, a)),
        Layer::ConfirmInterrupt => dispatch!(keys::CONFIRM_INTERRUPT_KEYS, |a, _n| {
            session::confirm_interrupt(app, a)
        }),
    }
}

/// The mode layer: what `Esc`, `ctrl-c`, and `:` do in each layer. `None` hands the key to
/// the layer's table, which only an editor's `:` needs (it is text there).
fn mode_key(app: &mut App, layer: Layer, mode: ModeKey) -> Option<Flow> {
    // `Esc` cancels and never navigates; `ctrl-c` quits from a non-editor layer and leaves an
    // editor; `:` opens the command line from a non-editor layer and is text in an editor.
    let done = Some(Flow::Continue);
    match (layer, mode) {
        (
            Layer::Disconnected
            | Layer::SignIn
            | Layer::HomeList
            | Layer::SessionList
            | Layer::Transcript
            | Layer::Help
            | Layer::ConfirmQuit
            | Layer::ConfirmInterrupt,
            ModeKey::Interrupt,
        ) => Some(overlay::request_quit(app)),
        (Layer::HomeFilter | Layer::Composer | Layer::CommandLine, ModeKey::Command) => None,
        (Layer::HomeList | Layer::SessionList | Layer::Transcript, ModeKey::Command) => {
            app.overlay = Some(Overlay::command_line());
            done
        }
        (
            Layer::Disconnected
            | Layer::SignIn
            | Layer::Help
            | Layer::ConfirmQuit
            | Layer::ConfirmInterrupt,
            ModeKey::Command,
        )
        | (Layer::Disconnected | Layer::SessionList | Layer::Transcript, ModeKey::Escape) => done,
        (Layer::SignIn, ModeKey::Escape) => {
            if matches!(app.client.auth(), AuthState::SigningIn(_)) {
                app.client.cancel_sign_in();
            }
            done
        }
        (Layer::HomeList, ModeKey::Escape)
        | (Layer::HomeFilter, ModeKey::Escape | ModeKey::Interrupt) => {
            app.home.clear_filter();
            done
        }
        (Layer::Composer, ModeKey::Escape | ModeKey::Interrupt) => {
            if let Screen::Session(screen) = &mut app.screen {
                screen.mode = SessionMode::Normal;
            }
            done
        }
        (
            Layer::CommandLine | Layer::Help | Layer::ConfirmQuit | Layer::ConfirmInterrupt,
            ModeKey::Escape,
        )
        | (Layer::CommandLine, ModeKey::Interrupt) => {
            app.overlay = None;
            done
        }
    }
}

/// A bracketed paste is text for the editor that has the keys, never keys: a newline in it
/// cannot submit, and the rest cannot run as normal-mode keys (prototype 9b89f0f). Line
/// breaks stay in the composer and become spaces on a one-line editor; elsewhere it is
/// dropped.
fn paste(app: &mut App, text: &str) {
    match app.layer() {
        Layer::Composer => {
            if let Screen::Session(screen) = &mut app.screen {
                screen.composer.paste(text);
            }
        }
        Layer::HomeFilter => app.home.type_filter(&one_line(text)),
        Layer::CommandLine => {
            if let Some(Overlay::CommandLine(line)) = &mut app.overlay {
                line.push_str(&one_line(text));
            }
        }
        Layer::Disconnected
        | Layer::SignIn
        | Layer::HomeList
        | Layer::SessionList
        | Layer::Transcript
        | Layer::Help
        | Layer::ConfirmQuit
        | Layer::ConfirmInterrupt => return,
    }
    app.dirty = true;
}

fn one_line(text: &str) -> String {
    text.replace("\r\n", " ")
        .chars()
        .map(|c| if c == '\n' || c == '\r' { ' ' } else { c })
        .filter(|c| !c.is_control())
        .collect()
}

fn reconnect(app: &mut App, action: DisconnectedAction) -> Flow {
    match action {
        DisconnectedAction::Retry => {
            app.connection = Connection::Connecting;
            Flow::Continue
        }
    }
}

fn sign_in(app: &mut App, action: SignInAction) -> Flow {
    match action {
        SignInAction::Start => {
            app.client.sign_in();
            Flow::Continue
        }
    }
}

/// Reacts to writes that settled: a refused send gives its text back to the composer of its
/// own target when that composer is empty; everything else is a notice.
fn on_settled(app: &mut App, settled: Vec<Settled>) {
    for event in settled {
        if let Settled::SendRefused { target, text, .. } = &event
            && let Screen::Session(screen) = &mut app.screen
            && &screen.target == target
        {
            screen.composer.restore_if_empty(text);
        }
        // The web shows no toast when a message is sent or an approval answered; the
        // transcript shows it.
        if !matches!(event, Settled::Confirmed { .. }) {
            app.notify(Notice::Settled(event));
        }
    }
}

/// Moves Home to the task named on the command line once the tasks shape has it, and puts a
/// newly opened session's cursor on its oldest pending approval, else the bottom
/// (entry-target-pending-approval), once its shapes have loaded.
fn follow_entry(app: &mut App) {
    if matches!(app.screen, Screen::Home)
        && let Some(slug) = &app.home.open_when_loaded
        && let Some(task) = app.client.task_by_slug(slug)
    {
        app.screen = Screen::Task(TaskScreen::new(task.id.clone()));
        app.home.open_when_loaded = None;
    }
    if let Screen::Session(screen) = &mut app.screen
        && screen.cursor == TranscriptCursor::Entering
    {
        let view = app.client.session_view(&screen.target);
        if view.health().health == Health::Live {
            screen.cursor = view
                .pending_approvals()
                .first()
                .and_then(|approval| session::key_of_approval(view.turns(), &approval.id))
                .map_or(TranscriptCursor::Tail, TranscriptCursor::At);
        }
    }
}

/// A task named on the command line or by the working directory's `.openlayer/tasks/<slug>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenArg {
    Task(TaskId),
    Slug(String),
}

/// The first screen. Never waits on the network: a slug resolves when the tasks shape
/// delivers it (no `tasks.list` paging, no `latest_session` call before the first frame).
pub fn first_screen(open: Option<OpenArg>) -> (Screen, HomeState) {
    let mut home = HomeState::new(TaskScope {
        mode: ScopeMode::Mine,
        selected_user_ids: Vec::new(),
        current_user_id: None,
    });
    match open {
        None => (Screen::Home, home),
        Some(OpenArg::Task(task)) => (Screen::Task(TaskScreen::new(task)), home),
        Some(OpenArg::Slug(slug)) => {
            home.open_when_loaded = Some(slug);
            (Screen::Home, home)
        }
    }
}
