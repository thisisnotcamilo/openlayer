pub mod artifact;
pub mod editor;
mod home;
pub mod keys;
mod launch;
pub mod matches;
pub mod message_box;
mod numbers;
mod overlay;
mod session;
mod task;
#[cfg(test)]
mod tests;
pub mod text;
mod transcript_search;

use std::time::{Duration, Instant};

use openlayer_client::view::{Health, ScopeMode, TaskScope};
use openlayer_client::{AuthState, DiscoveryError, Focus, Settled, TaskId};

use openlayer_client::{Client, Input, Submitted};

pub use artifact::pixels::{EmbedKey, EmbedSize, PixelDemand};
pub use artifact::{ArtifactPane, PaneFocus};
use editor::Editor;
pub use home::HomeState;
use keys::{DisconnectedAction, Feed, Key, KeySeq, Layer, ModeKey, SignInAction};
pub use launch::{LaunchField, LaunchMode, LaunchScreen};
pub use numbers::Numbers;
pub use overlay::{Interrupting, Overlay, owner_rows};
pub use session::{
    Composer, Fork, Place, SessionMode, SessionScreen, ShownStop, Stops, TranscriptCursor,
    TranscriptFrame, written_artifact,
};
pub use task::TaskScreen;
pub use transcript_search::{TranscriptSearch, input_summary};

/// The header, the blank row under it, and the status line.
const SCREEN_CHROME_ROWS: u16 = 3;

#[derive(Debug)]
pub enum Screen {
    Home,
    Task(TaskScreen),
    Session(SessionScreen),
    Launch(LaunchScreen),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Connection {
    Connecting,
    Connected,
    Failed(DiscoveryError),
}

pub struct App {
    pub client: Client,
    pub connection: Connection,
    pub screen: Screen,
    pub home: HomeState,
    pub overlay: Option<Overlay>,
    pub keys: KeySeq,
    pub panes: std::collections::HashMap<openlayer_client::SessionId, ArtifactPane>,
    drafts: std::collections::HashMap<openlayer_client::SessionId, Composer>,
    /// Launches begun and left, for this run.
    launches: std::collections::HashMap<openlayer_client::LaunchInto, LaunchScreen>,
    comment_drafts: artifact::drafts::CommentDrafts,
    closed_lists: std::collections::HashSet<TaskId>,
    pub transcript_frame: Option<TranscriptFrame>,
    pub comments_shown: bool,
    pub outline_shown: bool,
    pub numbers: Numbers,
    /// The embed sizes the shell reported. They live as long as the shell's renders, which
    /// reports each size once, so a viewer opened again lays its embeds out at once.
    embed_sizes: artifact::pixels::EmbedSizes,
    render_retry: u32,
    notice: Option<(Notice, Instant)>,
    pub now: Instant,
    pub size: (u16, u16),
    pub dirty: bool,
    /// How far the key help on screen scrolls, in rows; set from each frame, which wraps it.
    pub help_scroll_max: usize,
    /// The shell sets it before the first key, from what the terminal answered.
    pub reports_shift_enter: bool,
}

/// No `Debug`: a core input may carry a new session.
pub enum Msg {
    Key(Key),
    Paste(String),
    Resize(u16, u16),
    Core(Input),
    Tick,
    EmbedSized { key: EmbedKey, size: EmbedSize },
    Edited(Result<String, EditorFault>),
    ServerNotSaved,
    Clipboard(Option<String>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditorFault {
    Unwritable,
    NotStarted {
        command: String,
    },
    /// The editor returned at once and left the text as it was: it opened a window of its own,
    /// whose edits cannot come back.
    Detached {
        command: String,
    },
    Failed {
        command: String,
        code: Option<i32>,
    },
    Unreadable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Flow {
    Continue,
    Quit,
    /// Put this text on the terminal's clipboard (OSC 52): feedback where no session can take
    /// it.
    CopyToClipboard(String),
    EditExternally(String),
    /// Put this text on the system clipboard, with no notice.
    SetClipboard(String),
    ReadClipboard,
}

pub const NOTICE_LIFETIME: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notice {
    Unbound {
        key: Key,
        layer: Layer,
    },
    Settled(Settled),
    UnknownCommand(String),
    Refused(Refused),
    SearchWrapped {
        forward: bool,
    },
    Copied(openlayer_client::CopyReason),
    ServerNotSaved,
    SendRefused {
        why: openlayer_client::Refusal,
        above_draft: bool,
    },
    CommentRefused {
        why: openlayer_client::Refusal,
        reopened: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    Submit(openlayer_client::SubmitRefused),
    Answer(openlayer_client::AnswerRefused),
    NothingWaits,
    ApprovalsLoading,
    Queued(openlayer_client::QueuedRefused),
    NoQueuedMessage,
    NothingToInterrupt,
    NoArtifact,
    Comment(openlayer_client::CommentRefused),
    Deliver(openlayer_client::DeliverRefused),
    Resolve(openlayer_client::ResolveRefused),
    NothingToOpen,
    CommentsLoading,
    AlreadyFullScreen,
    TooNarrowToSplit { outline: bool, comments: bool },
    TooNarrowForOutline,
    NoComments,
    NoOutline,
    NothingToSearch,
    ArtifactLoading,
    NotSearchable,
    SearchActive,
    NoSearch,
    NoMatch(String),
    ClipboardTooLong,
    ExternalEditor(EditorFault),
    OnlyFoldedMatch(String),
    NoSessionOpen,
    SessionLoading,
    NoTitle,
    UnknownOption(String),
    NoLineNumbers,
    NoQueuedMessageToEdit,
    Fork(openlayer_client::ForkRefused),
    NotForking,
    Launch(openlayer_client::LaunchRefused),
    DirectoryIsTyped,
    NoTaskOpen,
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
            panes: std::collections::HashMap::new(),
            drafts: std::collections::HashMap::new(),
            launches: std::collections::HashMap::new(),
            comment_drafts: artifact::drafts::CommentDrafts::default(),
            closed_lists: std::collections::HashSet::new(),
            transcript_frame: None,
            comments_shown: false,
            outline_shown: false,
            numbers: Numbers::default(),
            embed_sizes: artifact::pixels::EmbedSizes::default(),
            render_retry: 0,
            notice: None,
            now,
            size: (80, 24),
            dirty: true,
            help_scroll_max: 0,
            reports_shift_enter: false,
        }
    }

    pub fn notice(&self) -> Option<&Notice> {
        self.notice.as_ref().map(|(notice, _)| notice)
    }

    fn notify(&mut self, notice: Notice) {
        self.notice = Some((notice, self.now + NOTICE_LIFETIME));
    }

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
            (None, Screen::Task(screen)) => screen.layer(),
            (None, Screen::Session(screen)) => screen.layer(),
            (None, Screen::Launch(screen)) => screen.layer(),
        }
    }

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

    /// Rows a screenful moves; `ctrl-d` moves half.
    fn page(&self) -> usize {
        let title_rows = match self.screen {
            Screen::Home => u16::from(self.home.shows_filter()),
            Screen::Launch(_) => 0,
            Screen::Task(_) | Screen::Session(_) => 1,
        };
        usize::from(self.size.1.saturating_sub(SCREEN_CHROME_ROWS + title_rows)).max(1)
    }
}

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
            app.client.tick(now);
            app.dirty = true;
            Flow::Continue
        }
        Msg::EmbedSized { key, size } => {
            artifact::embed_sized(app, key, size);
            Flow::Continue
        }
        Msg::Edited(edited) => {
            message_box::edited(app, edited);
            Flow::Continue
        }
        Msg::Clipboard(text) => message_box::clipboard_read(app, text),
        Msg::ServerNotSaved => {
            app.notify(Notice::ServerNotSaved);
            Flow::Continue
        }
    };
    follow_entry(app);
    artifact::show_by_default(app);
    artifact::refresh(app);
    let focus = focus_of(app);
    app.client.focus(focus);
    flow
}

pub fn focus_of(app: &App) -> Focus {
    match &app.screen {
        Screen::Home => Focus::Home(app.home.scope.clone()),
        Screen::Task(screen) => Focus::Task {
            task: screen.task.clone(),
            approvals_of: screen.cursor_session_needing_approval(&app.client),
            artifacts: screen.artifacts.focus(),
        },
        Screen::Session(screen) => Focus::Session {
            target: screen.target.clone(),
            artifacts: screen.artifacts.focus(),
        },
        Screen::Launch(screen) => Focus::Launch(screen.launches_into().clone()),
    }
}

impl App {
    pub fn pixel_demand(&self) -> PixelDemand<'_> {
        artifact::demand_of(self)
    }
}

fn route_key(app: &mut App, key: Key) -> Flow {
    app.dirty = true;
    // What the last key did says nothing of this one. The server's answers stay their time.
    if !matches!(
        app.notice(),
        Some(Notice::Settled(_) | Notice::SendRefused { .. } | Notice::CommentRefused { .. })
    ) {
        app.notice = None;
    }
    let layer = app.layer();
    if matches!(layer, Layer::BoxNormal | Layer::BoxVisual)
        && app.message_box().is_some_and(Editor::awaits_char)
        && let Some(c) = key.plain_char()
    {
        return message_box::take_char(app, c);
    }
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
                    message_box::drop_half_typed(app);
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
        Layer::BoxNormal => dispatch!(keys::BOX_NORMAL_KEYS, |a, n| message_box::vim(app, a, n)),
        Layer::BoxVisual => dispatch!(keys::BOX_VISUAL_KEYS, |a, n| message_box::vim(app, a, n)),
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
        Layer::ArtifactList => {
            dispatch!(keys::ARTIFACT_LIST_KEYS, |a, n| artifact::list(app, a, n))
        }
        Layer::Document => dispatch!(keys::DOCUMENT_KEYS, |a, n| artifact::document(app, a, n)),
        Layer::Selecting => dispatch!(keys::SELECTING_KEYS, |a, n| artifact::selecting(app, a, n)),
        Layer::CommentEditor => {
            dispatch!(keys::COMMENT_EDITOR_KEYS, |a, _n| message_box::insert(
                app, a
            ))
        }
        Layer::Threads => dispatch!(keys::THREADS_KEYS, |a, n| artifact::threads(app, a, n)),
        Layer::Outline => dispatch!(keys::OUTLINE_KEYS, |a, n| artifact::outline(app, a, n)),
        Layer::Search => dispatch!(keys::SEARCH_KEYS, |a, _n| artifact::search(app, a)),
        Layer::Launch => dispatch!(keys::LAUNCH_KEYS, |a, n| launch::choose(app, a, n)),
        Layer::LaunchDirectory => {
            dispatch!(keys::DIRECTORY_KEYS, |a, _n| launch::directory(app, a))
        }
        Layer::Drafts => dispatch!(keys::DRAFTS_KEYS, |a, n| launch::drafts(app, a, n)),
        Layer::OwnerPicker => {
            dispatch!(keys::OWNER_PICKER_KEYS, |a, n| overlay::owner_picker(
                app, a, n
            ))
        }
    }
}

#[expect(clippy::too_many_lines, reason = "one arm per layer and mode key")]
fn mode_key(app: &mut App, layer: Layer, mode: ModeKey) -> Option<Flow> {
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
            | Layer::ConfirmInterrupt
            | Layer::ArtifactList
            | Layer::Document
            | Layer::Threads
            | Layer::Outline
            | Layer::Launch
            | Layer::Drafts
            | Layer::OwnerPicker,
            ModeKey::Interrupt,
        ) => Some(overlay::request_quit(app)),
        (
            Layer::HomeFilter
            | Layer::Composer
            | Layer::CommandLine
            | Layer::CommentEditor
            | Layer::LaunchDirectory
            | Layer::Search,
            ModeKey::Command,
        ) => None,
        (
            Layer::HomeList
            | Layer::SessionList
            | Layer::Transcript
            | Layer::ArtifactList
            | Layer::Document
            | Layer::Threads
            | Layer::Launch
            | Layer::Outline,
            ModeKey::Command,
        ) => {
            app.overlay = Some(Overlay::command_line());
            done
        }
        (
            Layer::Disconnected
            | Layer::SignIn
            | Layer::Help
            | Layer::ConfirmQuit
            | Layer::ConfirmInterrupt
            | Layer::Selecting
            | Layer::BoxNormal
            | Layer::BoxVisual
            | Layer::Drafts
            | Layer::OwnerPicker,
            ModeKey::Command,
        )
        | (Layer::Disconnected | Layer::Launch, ModeKey::Escape) => done,
        (Layer::LaunchDirectory, ModeKey::Escape | ModeKey::Interrupt) => {
            launch::stop_editing(app);
            done
        }
        (
            Layer::SessionList | Layer::Transcript | Layer::ArtifactList | Layer::Document,
            ModeKey::Escape,
        ) => {
            artifact::clear_search(app);
            done
        }
        // `Esc` in a message box ends insert mode, and pressed again does nothing: a vim user
        // presses it out of habit, and the transcript's keys act on the agent.
        (
            Layer::Composer | Layer::CommentEditor | Layer::BoxNormal | Layer::BoxVisual,
            ModeKey::Escape | ModeKey::Interrupt,
        ) => {
            message_box::mode_key(app, mode);
            done
        }
        (Layer::Selecting | Layer::Threads | Layer::Outline, ModeKey::Escape)
        | (Layer::Selecting, ModeKey::Interrupt) => {
            artifact::cancel_mode(app);
            done
        }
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
        (
            Layer::CommandLine
            | Layer::Search
            | Layer::Help
            | Layer::ConfirmQuit
            | Layer::ConfirmInterrupt
            | Layer::Drafts
            | Layer::OwnerPicker,
            ModeKey::Escape,
        )
        | (Layer::CommandLine | Layer::Search, ModeKey::Interrupt) => {
            app.overlay = None;
            done
        }
    }
}

/// A bracketed paste is text for the editor that has the keys, never keys: a newline in it
/// cannot submit, and the rest cannot run as normal-mode keys. Line
/// breaks stay in the composer and become spaces on a one-line editor; elsewhere it is
/// dropped.
fn paste(app: &mut App, text: &str) {
    match app.layer() {
        Layer::Composer | Layer::CommentEditor | Layer::BoxNormal | Layer::BoxVisual => {
            message_box::paste(app, text);
        }
        Layer::HomeFilter => app.home.type_filter(&one_line(text)),
        Layer::LaunchDirectory => launch::type_directory(app, &one_line(text)),
        Layer::CommandLine | Layer::Search => {
            if let Some(Overlay::CommandLine(line) | Overlay::Search(line)) = &mut app.overlay {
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
        | Layer::ConfirmInterrupt
        | Layer::ArtifactList
        | Layer::Document
        | Layer::Selecting
        | Layer::Threads
        | Layer::Outline
        | Layer::Launch
        | Layer::Drafts
        | Layer::OwnerPicker => return,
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

fn on_settled(app: &mut App, settled: Vec<Settled>) {
    for event in settled {
        match event {
            Settled::SendRefused {
                target, text, why, ..
            } => {
                let above_draft = session::composer_of(app, &target).restore(&text);
                app.notify(Notice::SendRefused { why, above_draft });
            }
            Settled::CommentRefused { write, why, .. } => {
                let reopened = artifact::comment_refused(app, write);
                app.notify(Notice::CommentRefused { why, reopened });
            }
            Settled::ForkRefused {
                ref source,
                ref fork,
                ref draft,
                ..
            } => {
                session::fork_refused(app, source, fork, draft);
                app.notify(Notice::Settled(event));
            }
            Settled::LaunchRefused {
                ref session,
                ref draft,
                ..
            } => {
                launch::launch_refused(app, session, draft.clone());
                app.notify(Notice::Settled(event));
            }
            Settled::LaunchedElsewhere {
                ref session,
                ref launched,
                ref prompt,
                ..
            } => {
                launch::launched_elsewhere(app, session, launched, prompt);
                app.notify(Notice::Settled(event));
            }
            Settled::Confirmed { write } => {
                app.comment_drafts.settle(write);
            }
            Settled::Refused { .. }
            | Settled::AnsweredElsewhere { .. }
            | Settled::Unresolved { .. }
            | Settled::InterruptQueued { .. }
            | Settled::FeedbackRefused { .. }
            | Settled::ResolveRefused { .. }
            | Settled::UpdateRefused { .. }
            | Settled::EditRefused { .. }
            | Settled::FeedbackAccepted { .. }
            | Settled::AlreadyDelivered { .. } => app.notify(Notice::Settled(event)),
        }
    }
}

/// Puts the screen away, so that opening it again finds it as it was, and leaves Home.
fn leave_screen(app: &mut App) {
    // A task's pane is not kept, so only the comment being written in it is.
    if matches!(app.screen, Screen::Task(_)) {
        artifact::cancel_mode(app);
    }
    match std::mem::replace(&mut app.screen, Screen::Home) {
        Screen::Session(screen) => {
            let session = screen.target.session;
            app.panes.insert(session.clone(), screen.artifacts);
            if !screen.composer.is_blank() {
                app.drafts.insert(session, screen.composer);
            }
        }
        Screen::Launch(screen) => launch::remember(app, screen),
        Screen::Task(_) | Screen::Home => {}
    }
}

/// A newly opened session's cursor goes to its oldest pending approval, else the bottom
/// (entry-target-pending-approval).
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenArg {
    Task(TaskId),
    Slug(String),
}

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
