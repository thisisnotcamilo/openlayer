//! The TUI's state and its pure update (ADR 0012).
//!
//! `update` takes the state, one message, and the time, and does no I/O. It cannot: this
//! crate depends on neither tokio nor a terminal crate. Core effects go to the client's
//! outbox; the loop drains it into the driver. The shell's own effects are the [`Flow`] it
//! returns. After every message, `update` restates the focus from the screen
//! ([`focus_of`]), so the screen is the only place a session identity lives: the client's
//! running readers are derived from it, and every write takes its target from it.

pub mod artifact;
pub mod editor;
mod home;
pub mod keys;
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
pub use numbers::Numbers;
pub use overlay::{Interrupting, Overlay, owner_rows};
pub use session::{
    Composer, Place, SessionMode, SessionScreen, Stops, TranscriptCursor, TranscriptFrame,
    written_artifact,
};
pub use task::TaskScreen;
pub use transcript_search::{TranscriptSearch, input_summary};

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
    /// The artifact pane of each session left in this run, restored when it opens again.
    pub panes: std::collections::HashMap<openlayer_client::SessionId, ArtifactPane>,
    /// The message left unsent in each session left in this run.
    drafts: std::collections::HashMap<openlayer_client::SessionId, Composer>,
    comment_drafts: artifact::drafts::CommentDrafts,
    /// The tasks whose artifact list was closed with `q` on the session list, so it stays closed
    /// for the run. A session's own pane remembers the same of itself.
    closed_lists: std::collections::HashSet<TaskId>,
    /// What the last frame showed of the transcript, for the keys that move by screens.
    pub transcript_frame: Option<TranscriptFrame>,
    /// `t`: the comments column, hidden at start at every width; the choice holds for
    /// the run.
    pub comments_shown: bool,
    /// `o`: the outline, hidden at start; the choice holds for the run.
    pub outline_shown: bool,
    /// `:set nu` and its forms: the line numbers of the artifact and the transcript, for the run.
    pub numbers: Numbers,
    /// The embed sizes the shell reported. They live as long as the shell's renders, which
    /// reports each size once, so a viewer opened again lays its embeds out at once.
    embed_sizes: artifact::pixels::EmbedSizes,
    /// Bumped by `:reload`, so the shell tries the open artifact's failed renders again.
    render_retry: u32,
    /// The bottom line: what the last action did, or why it did nothing, until it expires.
    notice: Option<(Notice, Instant)>,
    pub now: Instant,
    pub size: (u16, u16),
    /// The screen changed since the last frame.
    pub dirty: bool,
    /// How far the key help on screen scrolls, in rows; set from each frame, which wraps it.
    pub help_scroll_max: usize,
    /// shift+enter arrives as [`keys::KeyCode::ShiftEnter`], not as enter. The shell sets it
    /// before the first key, from what the terminal answered.
    pub reports_shift_enter: bool,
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
    /// The shell learned how tall an embed is (slice B): its raster's rows, or that it draws
    /// as text. Layout data only; nothing about how the pixels reach the terminal.
    EmbedSized {
        key: EmbedKey,
        size: EmbedSize,
    },
    /// The answer to [`Flow::EditExternally`]: the text as the user left it.
    Edited(Result<String, EditorFault>),
    /// The server is open, but could not be saved as the one a bare start opens.
    ServerNotSaved,
    /// The answer to [`Flow::ReadClipboard`], before any later key: `None` when there is no
    /// text on the clipboard or no way to read it.
    Clipboard(Option<String>),
}

/// Why the user's editor returned no text. The text it was given is unchanged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditorFault {
    /// The text could not be saved to a file for the editor.
    Unwritable,
    /// The command in `$VISUAL` or `$EDITOR` was not found or cannot run.
    NotStarted { command: String },
    /// The editor returned at once and left the text as it was: it opened a window of its own,
    /// whose edits cannot come back.
    Detached { command: String },
    /// The editor ended with an error; `code` is `None` when a signal ended it, such as ctrl-c.
    Failed { command: String, code: Option<i32> },
    /// The file is gone or is no longer UTF-8 text.
    Unreadable,
}

/// What the loop does after an update.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Flow {
    Continue,
    Quit,
    /// Put this text on the terminal's clipboard (OSC 52): feedback where no session can take
    /// it.
    CopyToClipboard(String),
    /// Open this text in the user's editor, then answer with [`Msg::Edited`].
    EditExternally(String),
    /// Put this text on the system clipboard, with no notice.
    SetClipboard(String),
    /// Answer with [`Msg::Clipboard`].
    ReadClipboard,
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
    Settled(Settled),
    /// An unknown `:` command.
    UnknownCommand(String),
    /// A submit or an answer the client refused, with why.
    Refused(Refused),
    /// `n` or `N` went past the last match, or the first, and on from the other end.
    SearchWrapped {
        forward: bool,
    },
    /// Feedback was copied because no session can take it, with why.
    Copied(openlayer_client::CopyReason),
    ServerNotSaved,
    /// `reopened`: the comment is back in the editor, not only kept for its blocks.
    CommentRefused {
        why: openlayer_client::Refusal,
        reopened: bool,
    },
}

/// Why an action did nothing, for the copy module.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    Submit(openlayer_client::SubmitRefused),
    Answer(openlayer_client::AnswerRefused),
    /// `y`, `n`, or `Y` with no approval waiting.
    NothingWaits,
    ApprovalsLoading,
    /// A remove or send-now of a message that is no longer queued.
    Queued(openlayer_client::QueuedRefused),
    /// `dd` with the cursor off the queue.
    NoQueuedMessage,
    /// `I` while the agent is not working.
    NothingToInterrupt,
    /// `Enter` on an empty artifact list.
    NoArtifact,
    Comment(openlayer_client::CommentRefused),
    Deliver(openlayer_client::DeliverRefused),
    Resolve(openlayer_client::ResolveRefused),
    /// `Enter` in the viewer on a block that embeds no task artifact.
    NothingToOpen,
    /// A review key on a markdown artifact whose body or comments have not loaded.
    CommentsLoading,
    /// `f` with the artifact pane closed, where the sessions already fill the screen.
    AlreadyFullScreen,
    /// `f` where the artifact already fills the screen: too few columns to split at all, or with
    /// the columns shown beside the document.
    TooNarrowToSplit {
        outline: bool,
        comments: bool,
    },
    /// `o` where the screen has no room for the outline beside the comments.
    TooNarrowForOutline,
    /// `t` or `gc` on an artifact other than markdown.
    NoComments,
    /// `o` or `go` on an artifact other than markdown.
    NoOutline,
    /// A search on Home.
    NothingToSearch,
    /// `/`, `n`, or `N` before the artifact's body has loaded.
    ArtifactLoading,
    /// `/`, `n`, or `N` on a page or an image.
    NotSearchable,
    /// `n` outside the artifact during a search, where it would deny a tool call.
    SearchActive,
    /// `n` or `N` with nothing searched for.
    NoSearch,
    NoMatch(String),
    /// `p` with more on the clipboard than a message can be.
    ClipboardTooLong,
    /// `ctrl-g` got no text back. The draft is as it was.
    ExternalEditor(EditorFault),
    /// Only turns folded by a compaction match.
    OnlyFoldedMatch(String),
    /// A session command with no session open.
    NoSessionOpen,
    /// A session command before the session's row has loaded.
    SessionLoading,
    /// `:rename` with no title after it.
    NoTitle,
    /// `:set` with a word that names no option, or with none.
    UnknownOption(String),
    /// `:12` on a screen without line numbers.
    NoLineNumbers,
    /// `e` with the cursor off the queue.
    NoQueuedMessageToEdit,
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
            (None, Screen::Task(screen)) => screen.layer(),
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

    /// Rows a screenful moves (`ctrl-d` moves half): the terminal less the header, the blank row
    /// under it, the title of a task's lists, and the bottom line.
    fn page(&self) -> usize {
        let title = u16::from(!matches!(self.screen, Screen::Home));
        usize::from(self.size.1.saturating_sub(3 + title)).max(1)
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

/// The focus the screen implies. The only caller of `Client::focus`.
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
    }
}

impl App {
    /// What the screen needs as pixels; the loop hands it to the shell's `Pixels` after every
    /// update, beside `client.focus`.
    pub fn pixel_demand(&self) -> PixelDemand<'_> {
        artifact::demand_of(self)
    }
}

/// One key to exactly one handler: the mode layer for `Esc`, `ctrl-c`, and `:`, else the
/// current layer's own table.
///
/// Each arm pairs one layer with its own table and its own handler; the compiler checks the
/// match is exhaustive over `Layer`, and each handler is exhaustive over its action enum.
fn route_key(app: &mut App, key: Key) -> Flow {
    app.dirty = true;
    // What the last key did says nothing of this one. The server's answers stay their time.
    if !matches!(
        app.notice(),
        Some(Notice::Settled(_) | Notice::CommentRefused { .. })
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
        Layer::OwnerPicker => {
            dispatch!(keys::OWNER_PICKER_KEYS, |a, n| overlay::owner_picker(
                app, a, n
            ))
        }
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
            | Layer::ConfirmInterrupt
            | Layer::ArtifactList
            | Layer::Document
            | Layer::Threads
            | Layer::Outline
            | Layer::OwnerPicker,
            ModeKey::Interrupt,
        ) => Some(overlay::request_quit(app)),
        (
            Layer::HomeFilter
            | Layer::Composer
            | Layer::CommandLine
            | Layer::CommentEditor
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
            | Layer::OwnerPicker,
            ModeKey::Command,
        )
        | (Layer::Disconnected, ModeKey::Escape) => done,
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
        // `Esc` cancels the selection, or the keys of the outline or the comments column; it
        // never pops the back stack.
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

/// Reacts to writes that settled: a refused send gives its text back to the composer of its
/// own target when that composer is empty; everything else is a notice.
fn on_settled(app: &mut App, settled: Vec<Settled>) {
    for event in settled {
        if let Settled::SendRefused { target, text, .. } = &event {
            let composer = match &mut app.screen {
                Screen::Session(screen) if &screen.target == target => &mut screen.composer,
                _ => app.drafts.entry(target.session.clone()).or_default(),
            };
            composer.restore_if_empty(text);
        }
        if let Settled::CommentRefused { write, why, .. } = event {
            let reopened = artifact::comment_refused(app, write);
            app.notify(Notice::CommentRefused { why, reopened });
            continue;
        }
        if let Settled::Confirmed { write } = &event {
            app.comment_drafts.settle(*write);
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
