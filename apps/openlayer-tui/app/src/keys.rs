use crate::editor::{Operator, TextMotion, VimAction};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Key {
    pub code: KeyCode,
    pub ctrl: bool,
    pub alt: bool,
}

impl Key {
    pub(crate) fn plain_char(self) -> Option<char> {
        match self.code {
            _ if self.ctrl || self.alt => None,
            KeyCode::Char(c) => Some(c),
            KeyCode::Enter | KeyCode::ShiftEnter => Some('\n'),
            KeyCode::Tab => Some('\t'),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum KeyCode {
    Char(char),
    Enter,
    /// Only where the terminal reports it ([`crate::App::reports_shift_enter`]); elsewhere the
    /// key arrives as `Enter`.
    ShiftEnter,
    Esc,
    Backspace,
    Tab,
    Up,
    Down,
    Left,
    Right,
    PageUp,
    PageDown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Layer {
    Disconnected,
    SignIn,
    HomeList,
    HomeFilter,
    SessionList,
    Transcript,
    Composer,
    BoxNormal,
    BoxVisual,
    CommandLine,
    Help,
    ConfirmQuit,
    ConfirmInterrupt,
    ArtifactList,
    Document,
    Selecting,
    CommentEditor,
    Threads,
    Outline,
    Search,
    OwnerPicker,
    Launch,
    LaunchDirectory,
    Drafts,
}

impl Layer {
    pub const ALL: [Self; 24] = [
        Self::Disconnected,
        Self::SignIn,
        Self::HomeList,
        Self::HomeFilter,
        Self::SessionList,
        Self::Transcript,
        Self::Composer,
        Self::BoxNormal,
        Self::BoxVisual,
        Self::CommandLine,
        Self::Help,
        Self::ConfirmQuit,
        Self::ConfirmInterrupt,
        Self::ArtifactList,
        Self::Document,
        Self::Selecting,
        Self::CommentEditor,
        Self::Threads,
        Self::Outline,
        Self::Search,
        Self::OwnerPicker,
        Self::Launch,
        Self::LaunchDirectory,
        Self::Drafts,
    ];

    pub fn is_editor(self) -> bool {
        match self {
            Self::HomeFilter
            | Self::Composer
            | Self::CommandLine
            | Self::CommentEditor
            | Self::LaunchDirectory
            | Self::Search => true,
            Self::Disconnected
            | Self::SignIn
            | Self::HomeList
            | Self::SessionList
            | Self::Transcript
            | Self::BoxNormal
            | Self::BoxVisual
            | Self::Help
            | Self::ConfirmQuit
            | Self::ConfirmInterrupt
            | Self::ArtifactList
            | Self::Document
            | Self::Selecting
            | Self::Threads
            | Self::Outline
            | Self::Launch
            | Self::Drafts
            | Self::OwnerPicker => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModeKey {
    Escape,
    Interrupt,
    Command,
}

impl ModeKey {
    pub fn of(key: Key) -> Option<Self> {
        match key {
            Key {
                code: KeyCode::Esc,
                ctrl: false,
                alt: false,
            } => Some(Self::Escape),
            Key {
                code: KeyCode::Char('c'),
                ctrl: true,
                alt: false,
            } => Some(Self::Interrupt),
            Key {
                code: KeyCode::Char(':'),
                ctrl: false,
                alt: false,
            } => Some(Self::Command),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Motion {
    Down,
    Up,
    Top,
    Bottom,
    HalfDown,
    HalfUp,
    PageDown,
    PageUp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    Move,
    Mode,
    Item,
    Session,
    View,
    Quit,
    Text,
}

pub trait Action: Copy + std::fmt::Debug + 'static {
    fn reach(self) -> Reach;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HomeAction {
    Move(Motion),
    Open,
    Filter,
    Scope,
    Help,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HomeFilterAction {
    Type(char),
    Backspace,
    Keep,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionListAction {
    Move(Motion),
    Open,
    Approve,
    DenyOrNextMatch,
    ApproveAll,
    GoHome,
    Help,
    Pane,
    Artifacts,
    Search,
    PreviousMatch,
    FullScreen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TranscriptAction {
    Move(Motion),
    Insert,
    Toggle,
    Send,
    Remove,
    Queue,
    Interrupt,
    InterruptAndSend,
    Approve,
    DenyOrNextMatch,
    ApproveAll,
    Back,
    GoHome,
    Help,
    Pane,
    Artifacts,
    Search,
    PreviousMatch,
    FullScreen,
    OpenWritten,
    EditQueued,
    AutoAccept,
    Fork,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactListAction {
    Move(Motion),
    Open,
    Close,
    Leave,
    Search,
    NextMatch,
    PreviousMatch,
    FullScreen,
    Help,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocumentAction {
    Move(Motion),
    Right,
    Left,
    NextThread,
    PreviousThread,
    Select,
    Comment,
    Approve,
    Resolve,
    ToggleThreads,
    FullScreen,
    FocusThreads,
    ToggleOutline,
    FocusOutline,
    Search,
    NextMatch,
    PreviousMatch,
    OpenEmbed,
    Back,
    SendFeedback,
    Leave,
    Help,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectingAction {
    Move(Motion),
    Comment,
    Search,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InsertAction {
    Type(char),
    Newline,
    /// `ctrl-j`: a new line only where shift+enter arrives as enter.
    NewlineWithoutShift,
    Backspace,
    KillLine,
    Move(TextMotion),
    EditExternally,
    Submit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoxAction {
    Vim(VimAction),
    Submit,
    EditExternally,
    Leave,
    Help,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThreadsAction {
    Move(Motion),
    Jump,
    Resolve,
    Filter,
    Leave,
    Search,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutlineAction {
    Move(Motion),
    Jump,
    Leave,
    Search,
    Help,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchAction {
    Type(char),
    Backspace,
    Run,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OwnerPickerAction {
    Move(Motion),
    Toggle,
    Apply,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchAction {
    Move(Motion),
    Next,
    Previous,
    Change,
    Write,
    Launch,
    Back,
    Help,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DirectoryAction {
    Type(char),
    Backspace,
    Clear,
    Keep,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DraftsAction {
    Move(Motion),
    Open,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComposerAction {
    Edit(InsertAction),
    NextCommand,
    PreviousCommand,
    PickCommand,
    ArchiveOnFork,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandLineAction {
    Type(char),
    Backspace,
    Run,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisconnectedAction {
    Retry,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignInAction {
    Start,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HelpAction {
    Close,
    Search,
    Move(Motion),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfirmAction {
    Yes,
    No,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfirmInterruptAction {
    Interrupt,
    Cancel,
}

pub struct Binding<A: 'static> {
    pub keys: &'static [Key],
    pub action: A,
    pub help: &'static str,
}

pub struct KeyTable<A: 'static> {
    pub layer: Layer,
    pub bindings: &'static [Binding<A>],
    pub text: Option<fn(char) -> A>,
    pub counts: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Feed<A> {
    Act { action: A, count: Option<u32> },
    Pending,
    Unbound(Key),
}

/// Keys typed so far in the current layer. A sequence or count started in one layer is
/// dropped when the layer changes, so `g` in the list and `h` in the transcript never form
/// `gh` across a screen change.
#[derive(Debug, Default)]
pub struct KeySeq {
    layer: Option<Layer>,
    count: Option<u32>,
    keys: Vec<Key>,
}

impl KeySeq {
    pub fn feed<A: Action>(&mut self, table: &KeyTable<A>, key: Key) -> Feed<A> {
        if self.layer != Some(table.layer) {
            self.reset();
            self.layer = Some(table.layer);
        }
        if table.counts
            && self.keys.is_empty()
            && let Some(digit) = count_digit(key, self.count.is_some())
        {
            self.count = Some(
                self.count
                    .unwrap_or(0)
                    .saturating_mul(10)
                    .saturating_add(digit),
            );
            return Feed::Pending;
        }
        self.keys.push(key);
        if let Some(binding) = table
            .bindings
            .iter()
            .find(|b| b.keys == self.keys.as_slice())
        {
            let count = self.count;
            self.reset();
            return Feed::Act {
                action: binding.action,
                count,
            };
        }
        if table
            .bindings
            .iter()
            .any(|b| b.keys.starts_with(&self.keys))
        {
            return Feed::Pending;
        }
        let alone = self.keys.len() == 1;
        self.reset();
        match (table.text, key) {
            (
                Some(text),
                Key {
                    code: KeyCode::Char(c),
                    ctrl: false,
                    alt: false,
                },
            ) if alone => Feed::Act {
                action: text(c),
                count: None,
            },
            _ => Feed::Unbound(key),
        }
    }

    pub fn reset(&mut self) {
        self.count = None;
        self.keys.clear();
    }
}

fn count_digit(key: Key, counting: bool) -> Option<u32> {
    match key {
        Key {
            code: KeyCode::Char(c),
            ctrl: false,
            alt: false,
        } => c.to_digit(10).filter(|&d| d != 0 || counting),
        _ => None,
    }
}

impl Motion {
    pub fn apply(self, cursor: usize, len: usize, count: Option<u32>, page: usize) -> usize {
        let Some(last) = len.checked_sub(1) else {
            return 0;
        };
        let given = count.map(|count| usize::try_from(count).unwrap_or(usize::MAX));
        let count = given.unwrap_or(1);
        let page = page.max(1);
        let down = |step: usize| cursor.saturating_add(step.saturating_mul(count)).min(last);
        let up = |step: usize| cursor.saturating_sub(step.saturating_mul(count)).min(last);
        match self {
            Self::Down => down(1),
            Self::Up => up(1),
            Self::Top => given.map_or(0, |row| row.saturating_sub(1).min(last)),
            Self::Bottom => given.map_or(last, |row| row.saturating_sub(1).min(last)),
            Self::HalfDown => down((page / 2).max(1)),
            Self::HalfUp => up((page / 2).max(1)),
            Self::PageDown => down(page),
            Self::PageUp => up(page),
        }
    }
}

const fn ch(c: char) -> Key {
    Key {
        code: KeyCode::Char(c),
        ctrl: false,
        alt: false,
    }
}

const fn ctrl(c: char) -> Key {
    Key {
        code: KeyCode::Char(c),
        ctrl: true,
        alt: false,
    }
}

const fn code(code: KeyCode) -> Key {
    Key {
        code,
        ctrl: false,
        alt: false,
    }
}

#[rustfmt::skip]
pub static TRANSCRIPT_KEYS: KeyTable<TranscriptAction> = KeyTable {
    layer: Layer::Transcript,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: TranscriptAction::Move(Motion::Down), help: "Next item" },
        Binding { keys: &[code(KeyCode::Down)], action: TranscriptAction::Move(Motion::Down), help: "Next item" },
        Binding { keys: &[ch('k')], action: TranscriptAction::Move(Motion::Up), help: "Previous item" },
        Binding { keys: &[code(KeyCode::Up)], action: TranscriptAction::Move(Motion::Up), help: "Previous item" },
        Binding { keys: &[ch('g'), ch('g')], action: TranscriptAction::Move(Motion::Top), help: "First item" },
        Binding { keys: &[ch('G')], action: TranscriptAction::Move(Motion::Bottom), help: "Last item; the cursor then follows new items" },
        Binding { keys: &[ctrl('d')], action: TranscriptAction::Move(Motion::HalfDown), help: "Half a screen down" },
        Binding { keys: &[ctrl('u')], action: TranscriptAction::Move(Motion::HalfUp), help: "Half a screen up" },
        Binding { keys: &[ctrl('f')], action: TranscriptAction::Move(Motion::PageDown), help: "A screen down" },
        Binding { keys: &[ctrl('b')], action: TranscriptAction::Move(Motion::PageUp), help: "A screen up" },
        Binding { keys: &[code(KeyCode::PageDown)], action: TranscriptAction::Move(Motion::PageDown), help: "A screen down" },
        Binding { keys: &[code(KeyCode::PageUp)], action: TranscriptAction::Move(Motion::PageUp), help: "A screen up" },
        Binding { keys: &[ch('i')], action: TranscriptAction::Insert, help: "Write in the composer" },
        Binding { keys: &[code(KeyCode::Enter)], action: TranscriptAction::Toggle, help: "Expand or collapse" },
        Binding { keys: &[ch('S')], action: TranscriptAction::Send, help: "Send the composer's text, queued while the agent works; on a queued message, send it now" },
        Binding { keys: &[ch('Q')], action: TranscriptAction::Queue, help: "Queue the composer's text; sends it while the agent is idle" },
        Binding { keys: &[ch('X')], action: TranscriptAction::Interrupt, help: "Interrupt the agent's turn" },
        Binding { keys: &[ch('I')], action: TranscriptAction::InterruptAndSend, help: "Interrupt the agent's turn and send the composer's text; asks first while subagents run" },
        Binding { keys: &[ch('y')], action: TranscriptAction::Approve, help: "Approve the tool call under the cursor, else the oldest waiting" },
        Binding { keys: &[ch('n')], action: TranscriptAction::DenyOrNextMatch, help: "Deny the tool call under the cursor, else the oldest waiting; while a search is on, next match" },
        Binding { keys: &[ch('Y')], action: TranscriptAction::ApproveAll, help: "Approve every tool call waiting now" },
        Binding { keys: &[ch('d'), ch('d')], action: TranscriptAction::Remove, help: "Remove the queued message under the cursor" },
        Binding { keys: &[ch('q')], action: TranscriptAction::Back, help: "Back to the session list" },
        Binding { keys: &[ch('g'), ch('h')], action: TranscriptAction::GoHome, help: "Home" },
        Binding { keys: &[ch('?')], action: TranscriptAction::Help, help: "Show these keys" },
        Binding { keys: &[code(KeyCode::Tab)], action: TranscriptAction::Pane, help: "The keys to the artifact pane" },
        Binding { keys: &[ch('a')], action: TranscriptAction::Artifacts, help: "Show the task's artifacts" },
        Binding { keys: &[ch('/')], action: TranscriptAction::Search, help: "Search the transcript" },
        Binding { keys: &[ch('N')], action: TranscriptAction::PreviousMatch, help: "Previous match" },
        Binding { keys: &[ch('f')], action: TranscriptAction::FullScreen, help: "Show the session full screen, or split the screen again" },
        Binding { keys: &[ch('g'), ch('a')], action: TranscriptAction::OpenWritten, help: "Open the artifact the tool call wrote" },
        Binding { keys: &[ch('e')], action: TranscriptAction::EditQueued, help: "Edit the queued message under the cursor" },
        Binding { keys: &[ch('A')], action: TranscriptAction::AutoAccept, help: "Turn auto-accept edits on or off" },
        Binding { keys: &[ch('F')], action: TranscriptAction::Fork, help: "Fork from the message of yours under the cursor, into a new session" },
    ],
};

#[rustfmt::skip]
pub static ARTIFACT_LIST_KEYS: KeyTable<ArtifactListAction> = KeyTable {
    layer: Layer::ArtifactList,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: ArtifactListAction::Move(Motion::Down), help: "Next artifact" },
        Binding { keys: &[ch('k')], action: ArtifactListAction::Move(Motion::Up), help: "Previous artifact" },
        Binding { keys: &[ch('g'), ch('g')], action: ArtifactListAction::Move(Motion::Top), help: "First artifact" },
        Binding { keys: &[ch('G')], action: ArtifactListAction::Move(Motion::Bottom), help: "Last artifact" },
        Binding { keys: &[ctrl('d')], action: ArtifactListAction::Move(Motion::HalfDown), help: "Half a screen down" },
        Binding { keys: &[ctrl('u')], action: ArtifactListAction::Move(Motion::HalfUp), help: "Half a screen up" },
        Binding { keys: &[ctrl('f')], action: ArtifactListAction::Move(Motion::PageDown), help: "A screen down" },
        Binding { keys: &[ctrl('b')], action: ArtifactListAction::Move(Motion::PageUp), help: "A screen up" },
        Binding { keys: &[code(KeyCode::Enter)], action: ArtifactListAction::Open, help: "Open the artifact" },
        Binding { keys: &[ch('q')], action: ArtifactListAction::Close, help: "Close the artifact pane" },
        Binding { keys: &[code(KeyCode::Tab)], action: ArtifactListAction::Leave, help: "Back to the conversation; the list stays" },
        Binding { keys: &[ch('/')], action: ArtifactListAction::Search, help: "Search the artifacts' names" },
        Binding { keys: &[ch('n')], action: ArtifactListAction::NextMatch, help: "Next match" },
        Binding { keys: &[ch('N')], action: ArtifactListAction::PreviousMatch, help: "Previous match" },
        Binding { keys: &[ch('f')], action: ArtifactListAction::FullScreen, help: "Show the artifacts full screen, or split the screen again" },
        Binding { keys: &[ch('?')], action: ArtifactListAction::Help, help: "Show these keys" },
    ],
};

#[rustfmt::skip]
pub static DOCUMENT_KEYS: KeyTable<DocumentAction> = KeyTable {
    layer: Layer::Document,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: DocumentAction::Move(Motion::Down), help: "Next block" },
        Binding { keys: &[ch('k')], action: DocumentAction::Move(Motion::Up), help: "Previous block" },
        Binding { keys: &[ch('g'), ch('g')], action: DocumentAction::Move(Motion::Top), help: "First block" },
        Binding { keys: &[ch('G')], action: DocumentAction::Move(Motion::Bottom), help: "Last block" },
        Binding { keys: &[ctrl('d')], action: DocumentAction::Move(Motion::HalfDown), help: "Half a screen down" },
        Binding { keys: &[ctrl('u')], action: DocumentAction::Move(Motion::HalfUp), help: "Half a screen up" },
        Binding { keys: &[ctrl('f')], action: DocumentAction::Move(Motion::PageDown), help: "A screen down" },
        Binding { keys: &[ctrl('b')], action: DocumentAction::Move(Motion::PageUp), help: "A screen up" },
        Binding { keys: &[ch('z'), ch('l')], action: DocumentAction::Right, help: "Scroll a wide table or code half a screen right" },
        Binding { keys: &[ch('z'), ch('h')], action: DocumentAction::Left, help: "Scroll a wide table or code half a screen left" },
        Binding { keys: &[ch(']'), ch('c')], action: DocumentAction::NextThread, help: "Next block with a thread" },
        Binding { keys: &[ch('['), ch('c')], action: DocumentAction::PreviousThread, help: "Previous block with a thread" },
        Binding { keys: &[ch('v')], action: DocumentAction::Select, help: "Select whole blocks" },
        Binding { keys: &[ch('c')], action: DocumentAction::Comment, help: "Comment on the cursor block" },
        Binding { keys: &[ch('a')], action: DocumentAction::Approve, help: "Approve the cursor block" },
        Binding { keys: &[ch('r')], action: DocumentAction::Resolve, help: "Resolve the cursor block's thread" },
        Binding { keys: &[ch('t')], action: DocumentAction::ToggleThreads, help: "Show or hide the comments" },
        Binding { keys: &[ch('f')], action: DocumentAction::FullScreen, help: "Show the artifact full screen, or split the screen again" },
        Binding { keys: &[ch('g'), ch('c')], action: DocumentAction::FocusThreads, help: "Move through every comment" },
        Binding { keys: &[ch('o')], action: DocumentAction::ToggleOutline, help: "Show or hide the outline" },
        Binding { keys: &[ch('g'), ch('o')], action: DocumentAction::FocusOutline, help: "Move through the headings" },
        Binding { keys: &[ch('/')], action: DocumentAction::Search, help: "Search the artifact's text" },
        Binding { keys: &[ch('n')], action: DocumentAction::NextMatch, help: "Next match" },
        Binding { keys: &[ch('N')], action: DocumentAction::PreviousMatch, help: "Previous match" },
        Binding { keys: &[code(KeyCode::Enter)], action: DocumentAction::OpenEmbed, help: "Open the embedded artifact" },
        Binding { keys: &[ch('q')], action: DocumentAction::Back, help: "Back to the artifact this one was opened from, else the list" },
        Binding { keys: &[ch('S')], action: DocumentAction::SendFeedback, help: "Send the open comments to the agent and resolve them; copies them on a task" },
        Binding { keys: &[code(KeyCode::Tab)], action: DocumentAction::Leave, help: "Back to the conversation; the artifact stays" },
        Binding { keys: &[ch('?')], action: DocumentAction::Help, help: "Show these keys" },
    ],
};

#[rustfmt::skip]
pub static SELECTING_KEYS: KeyTable<SelectingAction> = KeyTable {
    layer: Layer::Selecting,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: SelectingAction::Move(Motion::Down), help: "Select the next block too" },
        Binding { keys: &[ch('k')], action: SelectingAction::Move(Motion::Up), help: "Select the previous block too" },
        Binding { keys: &[ch('c')], action: SelectingAction::Comment, help: "Comment on the selected blocks" },
        Binding { keys: &[ch('/')], action: SelectingAction::Search, help: "Search the artifact's text" },
    ],
};

pub const NEWLINE_WITHOUT_SHIFT: Key = ctrl('j');
const NEWLINE_HELP: &str = "New line, where the terminal does not tell shift+Enter from Enter";
const EXTERNAL_HELP: &str = "Edit the text in $VISUAL or $EDITOR";

#[rustfmt::skip]
pub static COMMENT_EDITOR_KEYS: KeyTable<InsertAction> = KeyTable {
    layer: Layer::CommentEditor,
    counts: false,
    text: Some(InsertAction::Type),
    bindings: &[
        Binding { keys: &[code(KeyCode::Enter)], action: InsertAction::Submit, help: "Post the comment" },
        Binding { keys: &[code(KeyCode::ShiftEnter)], action: InsertAction::Newline, help: "New line" },
        Binding { keys: &[NEWLINE_WITHOUT_SHIFT], action: InsertAction::NewlineWithoutShift, help: NEWLINE_HELP },
        Binding { keys: &[ctrl('g')], action: InsertAction::EditExternally, help: EXTERNAL_HELP },
        Binding { keys: &[code(KeyCode::Backspace)], action: InsertAction::Backspace, help: "Delete the character before the cursor" },
        Binding { keys: &[ctrl('u')], action: InsertAction::KillLine, help: "Delete back to the start of the line" },
        Binding { keys: &[code(KeyCode::Left)], action: InsertAction::Move(TextMotion::Left), help: "Left" },
        Binding { keys: &[code(KeyCode::Right)], action: InsertAction::Move(TextMotion::Right), help: "Right" },
        Binding { keys: &[code(KeyCode::Up)], action: InsertAction::Move(TextMotion::Up), help: "Up a line" },
        Binding { keys: &[code(KeyCode::Down)], action: InsertAction::Move(TextMotion::Down), help: "Down a line" },
    ],
};

#[rustfmt::skip]
pub static THREADS_KEYS: KeyTable<ThreadsAction> = KeyTable {
    layer: Layer::Threads,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: ThreadsAction::Move(Motion::Down), help: "Next comment" },
        Binding { keys: &[ch('k')], action: ThreadsAction::Move(Motion::Up), help: "Previous comment" },
        Binding { keys: &[code(KeyCode::Enter)], action: ThreadsAction::Jump, help: "Go to the comment's block" },
        Binding { keys: &[ch('r')], action: ThreadsAction::Resolve, help: "Resolve the thread" },
        Binding { keys: &[ch('f')], action: ThreadsAction::Filter, help: "Show open, resolved, or all comments" },
        Binding { keys: &[ch('q')], action: ThreadsAction::Leave, help: "Back to the document" },
        Binding { keys: &[ch('/')], action: ThreadsAction::Search, help: "Search the artifact's text" },
    ],
};

#[rustfmt::skip]
pub static OUTLINE_KEYS: KeyTable<OutlineAction> = KeyTable {
    layer: Layer::Outline,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: OutlineAction::Move(Motion::Down), help: "Next heading" },
        Binding { keys: &[ch('k')], action: OutlineAction::Move(Motion::Up), help: "Previous heading" },
        Binding { keys: &[ch('g'), ch('g')], action: OutlineAction::Move(Motion::Top), help: "First heading" },
        Binding { keys: &[ch('G')], action: OutlineAction::Move(Motion::Bottom), help: "Last heading" },
        Binding { keys: &[ctrl('d')], action: OutlineAction::Move(Motion::HalfDown), help: "Half a screen down" },
        Binding { keys: &[ctrl('u')], action: OutlineAction::Move(Motion::HalfUp), help: "Half a screen up" },
        Binding { keys: &[ctrl('f')], action: OutlineAction::Move(Motion::PageDown), help: "A screen down" },
        Binding { keys: &[ctrl('b')], action: OutlineAction::Move(Motion::PageUp), help: "A screen up" },
        Binding { keys: &[code(KeyCode::Enter)], action: OutlineAction::Jump, help: "Go to the heading, at the top of the screen" },
        Binding { keys: &[ch('q')], action: OutlineAction::Leave, help: "Back to the document" },
        Binding { keys: &[ch('/')], action: OutlineAction::Search, help: "Search the artifact's text" },
        Binding { keys: &[ch('?')], action: OutlineAction::Help, help: "Show these keys" },
    ],
};

#[rustfmt::skip]
pub static SEARCH_KEYS: KeyTable<SearchAction> = KeyTable {
    layer: Layer::Search,
    counts: false,
    text: Some(SearchAction::Type),
    bindings: &[
        Binding { keys: &[code(KeyCode::Backspace)], action: SearchAction::Backspace, help: "Delete the last character; on an empty search, leave it" },
        Binding { keys: &[code(KeyCode::Enter)], action: SearchAction::Run, help: "Go to the next match" },
    ],
};

#[rustfmt::skip]
pub static OWNER_PICKER_KEYS: KeyTable<OwnerPickerAction> = KeyTable {
    layer: Layer::OwnerPicker,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: OwnerPickerAction::Move(Motion::Down), help: "Next person" },
        Binding { keys: &[code(KeyCode::Down)], action: OwnerPickerAction::Move(Motion::Down), help: "Next person" },
        Binding { keys: &[ch('k')], action: OwnerPickerAction::Move(Motion::Up), help: "Previous person" },
        Binding { keys: &[code(KeyCode::Up)], action: OwnerPickerAction::Move(Motion::Up), help: "Previous person" },
        Binding { keys: &[ch('g'), ch('g')], action: OwnerPickerAction::Move(Motion::Top), help: "First person" },
        Binding { keys: &[ch('G')], action: OwnerPickerAction::Move(Motion::Bottom), help: "Last person" },
        Binding { keys: &[ch(' ')], action: OwnerPickerAction::Toggle, help: "Select or clear the person under the cursor" },
        Binding { keys: &[code(KeyCode::Enter)], action: OwnerPickerAction::Apply, help: "List the selected people's tasks on Home; with no one selected, everyone's" },
    ],
};

#[rustfmt::skip]
pub static LAUNCH_KEYS: KeyTable<LaunchAction> = KeyTable {
    layer: Layer::Launch,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: LaunchAction::Move(Motion::Down), help: "Next setting" },
        Binding { keys: &[code(KeyCode::Down)], action: LaunchAction::Move(Motion::Down), help: "Next setting" },
        Binding { keys: &[ch('k')], action: LaunchAction::Move(Motion::Up), help: "Previous setting" },
        Binding { keys: &[code(KeyCode::Up)], action: LaunchAction::Move(Motion::Up), help: "Previous setting" },
        Binding { keys: &[ch('l')], action: LaunchAction::Next, help: "Next choice" },
        Binding { keys: &[code(KeyCode::Right)], action: LaunchAction::Next, help: "Next choice" },
        Binding { keys: &[ch('h')], action: LaunchAction::Previous, help: "Previous choice" },
        Binding { keys: &[code(KeyCode::Left)], action: LaunchAction::Previous, help: "Previous choice" },
        Binding { keys: &[code(KeyCode::Enter)], action: LaunchAction::Change, help: "Type the directory; on another setting, next choice" },
        Binding { keys: &[ch('i')], action: LaunchAction::Write, help: "Write the prompt" },
        Binding { keys: &[ch('S')], action: LaunchAction::Launch, help: "Launch" },
        Binding { keys: &[ch('q')], action: LaunchAction::Back, help: "Back; what you wrote is kept for this run" },
        Binding { keys: &[ch('?')], action: LaunchAction::Help, help: "Show these keys" },
    ],
};

#[rustfmt::skip]
pub static DIRECTORY_KEYS: KeyTable<DirectoryAction> = KeyTable {
    layer: Layer::LaunchDirectory,
    counts: false,
    text: Some(DirectoryAction::Type),
    bindings: &[
        Binding { keys: &[code(KeyCode::Backspace)], action: DirectoryAction::Backspace, help: "Delete the last character" },
        Binding { keys: &[ctrl('u')], action: DirectoryAction::Clear, help: "Delete it all" },
        Binding { keys: &[code(KeyCode::Enter)], action: DirectoryAction::Keep, help: "Use this directory; an empty one is the default again" },
    ],
};

#[rustfmt::skip]
pub static DRAFTS_KEYS: KeyTable<DraftsAction> = KeyTable {
    layer: Layer::Drafts,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: DraftsAction::Move(Motion::Down), help: "Next draft" },
        Binding { keys: &[code(KeyCode::Down)], action: DraftsAction::Move(Motion::Down), help: "Next draft" },
        Binding { keys: &[ch('k')], action: DraftsAction::Move(Motion::Up), help: "Previous draft" },
        Binding { keys: &[code(KeyCode::Up)], action: DraftsAction::Move(Motion::Up), help: "Previous draft" },
        Binding { keys: &[ch('g'), ch('g')], action: DraftsAction::Move(Motion::Top), help: "First draft" },
        Binding { keys: &[ch('G')], action: DraftsAction::Move(Motion::Bottom), help: "Last draft" },
        Binding { keys: &[code(KeyCode::Enter)], action: DraftsAction::Open, help: "Open the draft to launch it" },
    ],
};

#[rustfmt::skip]
pub static COMPOSER_KEYS: KeyTable<ComposerAction> = KeyTable {
    layer: Layer::Composer,
    counts: false,
    text: Some(|c| ComposerAction::Edit(InsertAction::Type(c))),
    bindings: &[
        Binding { keys: &[code(KeyCode::Enter)], action: ComposerAction::Edit(InsertAction::Submit), help: "Send, queued while the agent works, then back to the transcript" },
        Binding { keys: &[code(KeyCode::ShiftEnter)], action: ComposerAction::Edit(InsertAction::Newline), help: "New line" },
        Binding { keys: &[NEWLINE_WITHOUT_SHIFT], action: ComposerAction::Edit(InsertAction::NewlineWithoutShift), help: NEWLINE_HELP },
        Binding { keys: &[ctrl('g')], action: ComposerAction::Edit(InsertAction::EditExternally), help: EXTERNAL_HELP },
        Binding { keys: &[code(KeyCode::Backspace)], action: ComposerAction::Edit(InsertAction::Backspace), help: "Delete the character before the cursor" },
        Binding { keys: &[ctrl('u')], action: ComposerAction::Edit(InsertAction::KillLine), help: "Delete back to the start of the line" },
        Binding { keys: &[code(KeyCode::Left)], action: ComposerAction::Edit(InsertAction::Move(TextMotion::Left)), help: "Left" },
        Binding { keys: &[code(KeyCode::Right)], action: ComposerAction::Edit(InsertAction::Move(TextMotion::Right)), help: "Right" },
        Binding { keys: &[code(KeyCode::Up)], action: ComposerAction::Edit(InsertAction::Move(TextMotion::Up)), help: "Up a line" },
        Binding { keys: &[code(KeyCode::Down)], action: ComposerAction::Edit(InsertAction::Move(TextMotion::Down)), help: "Down a line" },
        Binding { keys: &[ctrl('n')], action: ComposerAction::NextCommand, help: "Next slash command in the menu" },
        Binding { keys: &[ctrl('p')], action: ComposerAction::PreviousCommand, help: "Previous slash command in the menu" },
        Binding { keys: &[ctrl('y')], action: ComposerAction::PickCommand, help: "Complete the slash command chosen in the menu" },
        Binding { keys: &[ctrl('t')], action: ComposerAction::ArchiveOnFork, help: "While forking, archive the session it forks from, or keep it" },
    ],
};

const fn vim(key: &'static [Key], action: VimAction, help: &'static str) -> Binding<BoxAction> {
    Binding {
        keys: key,
        action: BoxAction::Vim(action),
        help,
    }
}

const fn to(key: &'static [Key], motion: TextMotion, help: &'static str) -> Binding<BoxAction> {
    vim(key, VimAction::Move(motion), help)
}

const fn find(
    key: &'static [Key],
    forward: bool,
    till: bool,
    help: &'static str,
) -> Binding<BoxAction> {
    vim(key, VimAction::Find { forward, till }, help)
}

#[rustfmt::skip]
pub static BOX_NORMAL_KEYS: KeyTable<BoxAction> = KeyTable {
    layer: Layer::BoxNormal,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[code(KeyCode::Enter)], action: BoxAction::Submit, help: "Send the message, or post the comment" },
        Binding { keys: &[ctrl('g')], action: BoxAction::EditExternally, help: EXTERNAL_HELP },
        Binding { keys: &[ch('q')], action: BoxAction::Leave, help: "Back to the transcript or the document, keeping the draft" },
        Binding { keys: &[ch('?')], action: BoxAction::Help, help: "Show these keys" },
        vim(&[ch('i')], VimAction::InsertBefore, "Insert before the cursor; after an operator, inside a text object"),
        vim(&[ch('a')], VimAction::InsertAfter, "Insert after the cursor; after an operator, around a text object"),
        vim(&[ch('I')], VimAction::InsertLineStart, "Insert at the start of the line"),
        vim(&[ch('A')], VimAction::InsertLineEnd, "Insert at the end of the line"),
        vim(&[ch('o')], VimAction::OpenBelow, "Insert on a new line below"),
        vim(&[ch('O')], VimAction::OpenAbove, "Insert on a new line above"),
        to(&[ch('h')], TextMotion::Left, "Left"),
        to(&[code(KeyCode::Left)], TextMotion::Left, "Left"),
        to(&[ch('l')], TextMotion::Right, "Right"),
        to(&[code(KeyCode::Right)], TextMotion::Right, "Right"),
        to(&[ch('j')], TextMotion::Down, "Down a line"),
        to(&[code(KeyCode::Down)], TextMotion::Down, "Down a line"),
        to(&[ch('k')], TextMotion::Up, "Up a line"),
        to(&[code(KeyCode::Up)], TextMotion::Up, "Up a line"),
        to(&[ch('w')], TextMotion::WordForward, "Next word"),
        to(&[ch('b')], TextMotion::WordBack, "Start of the word"),
        to(&[ch('e')], TextMotion::WordEnd, "End of the word"),
        to(&[ch('0')], TextMotion::LineStart, "Start of the line"),
        to(&[ch('^')], TextMotion::FirstNonBlank, "First character of the line that is not a space"),
        to(&[ch('$')], TextMotion::LineEnd, "End of the line"),
        to(&[ch('g'), ch('g')], TextMotion::Top, "First line"),
        to(&[ch('G')], TextMotion::Bottom, "Last line"),
        find(&[ch('f')], true, false, "To the next character you type, on the line"),
        find(&[ch('F')], false, false, "Back to the character you type"),
        find(&[ch('t')], true, true, "To just before the next character you type"),
        find(&[ch('T')], false, true, "Back to just after the character you type"),
        vim(&[ch(';')], VimAction::RepeatFind { reverse: false }, "Repeat the last f, F, t, or T"),
        vim(&[ch(',')], VimAction::RepeatFind { reverse: true }, "Repeat it the other way"),
        vim(&[ch('d')], VimAction::Operate(Operator::Delete), "Delete what the next motion or text object covers; dd a line"),
        vim(&[ch('c')], VimAction::Operate(Operator::Change), "Delete it and insert; cc a line"),
        vim(&[ch('y')], VimAction::Operate(Operator::Yank), "Copy it; yy a line"),
        vim(&[ch('D')], VimAction::DeleteToEnd, "Delete to the end of the line"),
        vim(&[ch('C')], VimAction::ChangeToEnd, "Delete to the end of the line and insert"),
        vim(&[ch('x')], VimAction::DeleteChar, "Delete the character under the cursor"),
        vim(&[ch('r')], VimAction::Replace, "Replace it with the character you type"),
        vim(&[ch('J')], VimAction::Join, "Join the next line to this one"),
        vim(&[ch('p')], VimAction::Put { before: false }, "Paste the clipboard after the cursor"),
        vim(&[ch('P')], VimAction::Put { before: true }, "Paste the clipboard before the cursor"),
        vim(&[ch('u')], VimAction::Undo, "Undo"),
        vim(&[ctrl('r')], VimAction::Redo, "Redo"),
        vim(&[ch('v')], VimAction::Visual, "Select characters"),
        vim(&[ch('V')], VimAction::VisualLine, "Select lines"),
    ],
};

#[rustfmt::skip]
pub static BOX_VISUAL_KEYS: KeyTable<BoxAction> = KeyTable {
    layer: Layer::BoxVisual,
    counts: true,
    text: None,
    bindings: &[
        vim(&[ch('d')], VimAction::Operate(Operator::Delete), "Delete the selection"),
        vim(&[ch('x')], VimAction::DeleteChar, "Delete the selection"),
        vim(&[ch('c')], VimAction::Operate(Operator::Change), "Delete the selection and insert"),
        vim(&[ch('y')], VimAction::Operate(Operator::Yank), "Copy the selection"),
        vim(&[ch('p')], VimAction::Put { before: false }, "Paste the clipboard over the selection"),
        vim(&[ch('i')], VimAction::InsertBefore, "Select inside: w, a quote, or a bracket follows"),
        vim(&[ch('a')], VimAction::InsertAfter, "Select around: w, a quote, or a bracket follows"),
        vim(&[ch('v')], VimAction::Visual, "Select characters; again, back to normal mode"),
        vim(&[ch('V')], VimAction::VisualLine, "Select lines; again, back to normal mode"),
        to(&[ch('h')], TextMotion::Left, "Left"),
        to(&[code(KeyCode::Left)], TextMotion::Left, "Left"),
        to(&[ch('l')], TextMotion::Right, "Right"),
        to(&[code(KeyCode::Right)], TextMotion::Right, "Right"),
        to(&[ch('j')], TextMotion::Down, "Down a line"),
        to(&[code(KeyCode::Down)], TextMotion::Down, "Down a line"),
        to(&[ch('k')], TextMotion::Up, "Up a line"),
        to(&[code(KeyCode::Up)], TextMotion::Up, "Up a line"),
        to(&[ch('w')], TextMotion::WordForward, "Next word"),
        to(&[ch('b')], TextMotion::WordBack, "Start of the word"),
        to(&[ch('e')], TextMotion::WordEnd, "End of the word"),
        to(&[ch('0')], TextMotion::LineStart, "Start of the line"),
        to(&[ch('^')], TextMotion::FirstNonBlank, "First character of the line that is not a space"),
        to(&[ch('$')], TextMotion::LineEnd, "End of the line"),
        to(&[ch('g'), ch('g')], TextMotion::Top, "First line"),
        to(&[ch('G')], TextMotion::Bottom, "Last line"),
        find(&[ch('f')], true, false, "To the next character you type, on the line"),
        find(&[ch('F')], false, false, "Back to the character you type"),
        find(&[ch('t')], true, true, "To just before the next character you type"),
        find(&[ch('T')], false, true, "Back to just after the character you type"),
        vim(&[ch(';')], VimAction::RepeatFind { reverse: false }, "Repeat the last f, F, t, or T"),
        vim(&[ch(',')], VimAction::RepeatFind { reverse: true }, "Repeat it the other way"),
        Binding { keys: &[ctrl('g')], action: BoxAction::EditExternally, help: EXTERNAL_HELP },
        Binding { keys: &[ch('?')], action: BoxAction::Help, help: "Show these keys" },
    ],
};

#[rustfmt::skip]
pub static HOME_KEYS: KeyTable<HomeAction> = KeyTable {
    layer: Layer::HomeList,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: HomeAction::Move(Motion::Down), help: "Next task" },
        Binding { keys: &[code(KeyCode::Down)], action: HomeAction::Move(Motion::Down), help: "Next task" },
        Binding { keys: &[ch('k')], action: HomeAction::Move(Motion::Up), help: "Previous task" },
        Binding { keys: &[code(KeyCode::Up)], action: HomeAction::Move(Motion::Up), help: "Previous task" },
        Binding { keys: &[ch('g'), ch('g')], action: HomeAction::Move(Motion::Top), help: "First task" },
        Binding { keys: &[ch('G')], action: HomeAction::Move(Motion::Bottom), help: "Last task" },
        Binding { keys: &[ctrl('d')], action: HomeAction::Move(Motion::HalfDown), help: "Half a screen down" },
        Binding { keys: &[ctrl('u')], action: HomeAction::Move(Motion::HalfUp), help: "Half a screen up" },
        Binding { keys: &[code(KeyCode::Enter)], action: HomeAction::Open, help: "Open the task" },
        Binding { keys: &[ch('/')], action: HomeAction::Filter, help: "Filter by name" },
        Binding { keys: &[ch('o')], action: HomeAction::Scope, help: "Whose tasks" },
        Binding { keys: &[ch('?')], action: HomeAction::Help, help: "Show these keys" },
    ],
};

#[rustfmt::skip]
pub static HOME_FILTER_KEYS: KeyTable<HomeFilterAction> = KeyTable {
    layer: Layer::HomeFilter,
    counts: false,
    text: Some(HomeFilterAction::Type),
    bindings: &[
        Binding { keys: &[code(KeyCode::Backspace)], action: HomeFilterAction::Backspace, help: "Delete the last character; on an empty filter, leave it" },
        Binding { keys: &[code(KeyCode::Enter)], action: HomeFilterAction::Keep, help: "Keep the filter" },
    ],
};

#[rustfmt::skip]
pub static SESSION_LIST_KEYS: KeyTable<SessionListAction> = KeyTable {
    layer: Layer::SessionList,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: SessionListAction::Move(Motion::Down), help: "Next session" },
        Binding { keys: &[code(KeyCode::Down)], action: SessionListAction::Move(Motion::Down), help: "Next session" },
        Binding { keys: &[ch('k')], action: SessionListAction::Move(Motion::Up), help: "Previous session" },
        Binding { keys: &[code(KeyCode::Up)], action: SessionListAction::Move(Motion::Up), help: "Previous session" },
        Binding { keys: &[ch('g'), ch('g')], action: SessionListAction::Move(Motion::Top), help: "First session" },
        Binding { keys: &[ch('G')], action: SessionListAction::Move(Motion::Bottom), help: "Last session" },
        Binding { keys: &[ctrl('d')], action: SessionListAction::Move(Motion::HalfDown), help: "Half a screen down" },
        Binding { keys: &[ctrl('u')], action: SessionListAction::Move(Motion::HalfUp), help: "Half a screen up" },
        Binding { keys: &[ctrl('f')], action: SessionListAction::Move(Motion::PageDown), help: "A screen down" },
        Binding { keys: &[ctrl('b')], action: SessionListAction::Move(Motion::PageUp), help: "A screen up" },
        Binding { keys: &[code(KeyCode::Enter)], action: SessionListAction::Open, help: "Open the session" },
        Binding { keys: &[ch('y')], action: SessionListAction::Approve, help: "Approve the oldest tool call waiting in this session" },
        Binding { keys: &[ch('n')], action: SessionListAction::DenyOrNextMatch, help: "Deny the oldest tool call waiting in this session; while a search is on, next match" },
        Binding { keys: &[ch('Y')], action: SessionListAction::ApproveAll, help: "Approve every tool call waiting now in this session" },
        Binding { keys: &[ch('g'), ch('h')], action: SessionListAction::GoHome, help: "Home" },
        Binding { keys: &[ch('?')], action: SessionListAction::Help, help: "Show these keys" },
        Binding { keys: &[code(KeyCode::Tab)], action: SessionListAction::Pane, help: "The keys to the artifact pane" },
        Binding { keys: &[ch('a')], action: SessionListAction::Artifacts, help: "Show the task's artifacts" },
        Binding { keys: &[ch('/')], action: SessionListAction::Search, help: "Search the sessions' titles" },
        Binding { keys: &[ch('N')], action: SessionListAction::PreviousMatch, help: "Previous match" },
        Binding { keys: &[ch('f')], action: SessionListAction::FullScreen, help: "Show the sessions full screen, or split the screen again" },
    ],
};

#[rustfmt::skip]
pub static COMMAND_LINE_KEYS: KeyTable<CommandLineAction> = KeyTable {
    layer: Layer::CommandLine,
    counts: false,
    text: Some(CommandLineAction::Type),
    bindings: &[
        Binding { keys: &[code(KeyCode::Backspace)], action: CommandLineAction::Backspace, help: "Delete the last character; on an empty line, leave it" },
        Binding { keys: &[code(KeyCode::Enter)], action: CommandLineAction::Run, help: "Run the command" },
    ],
};

#[rustfmt::skip]
pub static DISCONNECTED_KEYS: KeyTable<DisconnectedAction> = KeyTable {
    layer: Layer::Disconnected,
    counts: false,
    text: None,
    bindings: &[
        Binding { keys: &[code(KeyCode::Enter)], action: DisconnectedAction::Retry, help: "Try to reach the server again" },
    ],
};

#[rustfmt::skip]
pub static SIGN_IN_KEYS: KeyTable<SignInAction> = KeyTable {
    layer: Layer::SignIn,
    counts: false,
    text: None,
    bindings: &[
        Binding { keys: &[code(KeyCode::Enter)], action: SignInAction::Start, help: "Sign in with a browser" },
    ],
};

#[rustfmt::skip]
pub static HELP_KEYS: KeyTable<HelpAction> = KeyTable {
    layer: Layer::Help,
    counts: true,
    text: None,
    bindings: &[
        Binding { keys: &[ch('j')], action: HelpAction::Move(Motion::Down), help: "Scroll down" },
        Binding { keys: &[code(KeyCode::Down)], action: HelpAction::Move(Motion::Down), help: "Scroll down" },
        Binding { keys: &[ch('k')], action: HelpAction::Move(Motion::Up), help: "Scroll up" },
        Binding { keys: &[code(KeyCode::Up)], action: HelpAction::Move(Motion::Up), help: "Scroll up" },
        Binding { keys: &[ch('q')], action: HelpAction::Close, help: "Close" },
        Binding { keys: &[ch('/')], action: HelpAction::Search, help: "Close, and search" },
    ],
};

#[rustfmt::skip]
pub static CONFIRM_KEYS: KeyTable<ConfirmAction> = KeyTable {
    layer: Layer::ConfirmQuit,
    counts: false,
    text: None,
    bindings: &[
        Binding { keys: &[ch('y')], action: ConfirmAction::Yes, help: "Quit anyway" },
        Binding { keys: &[ch('n')], action: ConfirmAction::No, help: "Stay" },
    ],
};

#[rustfmt::skip]
pub static CONFIRM_INTERRUPT_KEYS: KeyTable<ConfirmInterruptAction> = KeyTable {
    layer: Layer::ConfirmInterrupt,
    counts: false,
    text: None,
    bindings: &[
        Binding { keys: &[ch('y')], action: ConfirmInterruptAction::Interrupt, help: "Interrupt and send" },
        Binding { keys: &[ch('n')], action: ConfirmInterruptAction::Cancel, help: "Keep the subagents running" },
    ],
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Quit,
    ForceQuit,
    Logout,
    SendComments,
    Reload,
    Bypass,
    Archive,
    Unarchive,
    Rename(String),
    Owners,
    New,
    NewSession,
    Drafts,
    Line(u32),
    Set(String),
}

pub struct CommandBinding {
    pub names: &'static [&'static str],
    takes: Takes,
    pub help: &'static str,
}

enum Takes {
    Nothing(Command),
    Text(fn(String) -> Command),
    /// The line is a number and has no name; the one in the table is for the docs.
    OnlyDigits,
}

pub static COMMANDS: &[CommandBinding] = &[
    CommandBinding {
        names: &["q", "quit"],
        takes: Takes::Nothing(Command::Quit),
        help: "Quit; asks once while a write waits to be confirmed",
    },
    CommandBinding {
        names: &["q!", "quit!"],
        takes: Takes::Nothing(Command::ForceQuit),
        help: "Quit without asking",
    },
    CommandBinding {
        names: &["logout"],
        takes: Takes::Nothing(Command::Logout),
        help: "Sign out of openlayer-tui; the CLI stays signed in",
    },
    CommandBinding {
        names: &["send-comments"],
        takes: Takes::Nothing(Command::SendComments),
        help: "Send the open artifact's comments to the agent without resolving them",
    },
    CommandBinding {
        names: &["reload"],
        takes: Takes::Nothing(Command::Reload),
        help: "Load the open artifact again, retrying what failed to render",
    },
    CommandBinding {
        names: &["bypass"],
        takes: Takes::Nothing(Command::Bypass),
        help: "Turn bypass permissions on or off for the open session; the agent then runs every tool without asking",
    },
    CommandBinding {
        names: &["archive"],
        takes: Takes::Nothing(Command::Archive),
        help: "Archive the open session",
    },
    CommandBinding {
        names: &["unarchive"],
        takes: Takes::Nothing(Command::Unarchive),
        help: "Unarchive the open session",
    },
    CommandBinding {
        names: &["owners"],
        takes: Takes::Nothing(Command::Owners),
        help: "Pick whose tasks Home lists in everyone's scope",
    },
    CommandBinding {
        names: &["new"],
        takes: Takes::Nothing(Command::New),
        help: "Launch a new task",
    },
    CommandBinding {
        names: &["new-session"],
        takes: Takes::Nothing(Command::NewSession),
        help: "Launch a new session on the open task",
    },
    CommandBinding {
        names: &["drafts"],
        takes: Takes::Nothing(Command::Drafts),
        help: "List your drafts from the web, to launch one",
    },
    CommandBinding {
        names: &["rename"],
        takes: Takes::Text(Command::Rename),
        help: "Rename the open session: `:rename <title>`",
    },
    CommandBinding {
        names: &["{number}"],
        takes: Takes::OnlyDigits,
        help: "Go to the line with that number in the artifact or the transcript",
    },
    CommandBinding {
        names: &["set"],
        takes: Takes::Text(Command::Set),
        help: "Line numbers for this run: `:set nu` (or `number`) each line's own, `:set rnu` (or `relativenumber`) the distance from the cursor; `nonu` and `nornu` turn them off, `nu!` and `rnu!` flip them",
    },
];

impl Command {
    pub fn parse(line: &str) -> Option<Self> {
        let line = line.trim();
        if !line.is_empty() && line.bytes().all(|b| b.is_ascii_digit()) {
            // A number past `u32` is past every last line.
            return Some(Self::Line(line.parse().unwrap_or(u32::MAX)));
        }
        let (name, rest) = line
            .split_once(char::is_whitespace)
            .map_or((line, ""), |(name, rest)| (name, rest.trim()));
        let name = name.to_lowercase();
        let binding = COMMANDS
            .iter()
            .find(|binding| binding.names.contains(&name.as_str()))?;
        match &binding.takes {
            Takes::Nothing(command) => rest.is_empty().then(|| command.clone()),
            Takes::Text(command) => Some(command(rest.to_owned())),
            Takes::OnlyDigits => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub keys: &'static [Key],
    pub reach: Reach,
    /// The action's `Debug` form, so two bindings of one action compare equal.
    pub action: String,
    pub help: &'static str,
}

fn rows<A: Action>(table: &KeyTable<A>) -> Vec<Row> {
    table
        .bindings
        .iter()
        .map(|binding| Row {
            keys: binding.keys,
            reach: binding.action.reach(),
            action: format!("{:?}", binding.action),
            help: binding.help,
        })
        .collect()
}

pub fn table_rows(layer: Layer) -> Vec<Row> {
    match layer {
        Layer::Disconnected => rows(&DISCONNECTED_KEYS),
        Layer::SignIn => rows(&SIGN_IN_KEYS),
        Layer::HomeList => rows(&HOME_KEYS),
        Layer::HomeFilter => rows(&HOME_FILTER_KEYS),
        Layer::SessionList => rows(&SESSION_LIST_KEYS),
        Layer::Transcript => rows(&TRANSCRIPT_KEYS),
        Layer::Composer => rows(&COMPOSER_KEYS),
        Layer::BoxNormal => rows(&BOX_NORMAL_KEYS),
        Layer::BoxVisual => rows(&BOX_VISUAL_KEYS),
        Layer::CommandLine => rows(&COMMAND_LINE_KEYS),
        Layer::Help => rows(&HELP_KEYS),
        Layer::ConfirmQuit => rows(&CONFIRM_KEYS),
        Layer::ConfirmInterrupt => rows(&CONFIRM_INTERRUPT_KEYS),
        Layer::ArtifactList => rows(&ARTIFACT_LIST_KEYS),
        Layer::Document => rows(&DOCUMENT_KEYS),
        Layer::Selecting => rows(&SELECTING_KEYS),
        Layer::CommentEditor => rows(&COMMENT_EDITOR_KEYS),
        Layer::Threads => rows(&THREADS_KEYS),
        Layer::Outline => rows(&OUTLINE_KEYS),
        Layer::Search => rows(&SEARCH_KEYS),
        Layer::OwnerPicker => rows(&OWNER_PICKER_KEYS),
        Layer::Launch => rows(&LAUNCH_KEYS),
        Layer::LaunchDirectory => rows(&DIRECTORY_KEYS),
        Layer::Drafts => rows(&DRAFTS_KEYS),
    }
}

impl Action for LaunchAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) => Reach::Move,
            Self::Next | Self::Previous | Self::Change => Reach::Item,
            Self::Write | Self::Back | Self::Help => Reach::Mode,
            Self::Launch => Reach::Session,
        }
    }
}

impl Action for DirectoryAction {
    fn reach(self) -> Reach {
        match self {
            Self::Type(_) | Self::Backspace | Self::Clear => Reach::Text,
            Self::Keep => Reach::Mode,
        }
    }
}

impl Action for DraftsAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) => Reach::Move,
            Self::Open => Reach::Mode,
        }
    }
}

impl Action for OwnerPickerAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) => Reach::Move,
            Self::Toggle => Reach::Item,
            Self::Apply => Reach::Mode,
        }
    }
}

impl Action for ArtifactListAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) | Self::NextMatch | Self::PreviousMatch => Reach::Move,
            Self::Open | Self::Close | Self::Leave | Self::Search | Self::Help => Reach::Mode,
            Self::FullScreen => Reach::View,
        }
    }
}

impl Action for DocumentAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_)
            | Self::Right
            | Self::Left
            | Self::NextThread
            | Self::PreviousThread
            | Self::NextMatch
            | Self::PreviousMatch => Reach::Move,
            Self::Select
            | Self::Search
            | Self::FocusOutline
            | Self::FocusThreads
            | Self::OpenEmbed
            | Self::Back
            | Self::Leave
            | Self::Help => Reach::Mode,
            Self::Comment | Self::Approve | Self::Resolve => Reach::Item,
            Self::ToggleOutline | Self::ToggleThreads | Self::FullScreen => Reach::View,
            Self::SendFeedback => Reach::Session,
        }
    }
}

impl Action for OutlineAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) => Reach::Move,
            Self::Jump | Self::Leave | Self::Search | Self::Help => Reach::Mode,
        }
    }
}

impl Action for SearchAction {
    fn reach(self) -> Reach {
        match self {
            Self::Type(_) | Self::Backspace => Reach::Text,
            Self::Run => Reach::Mode,
        }
    }
}

impl Action for SelectingAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) => Reach::Move,
            Self::Comment => Reach::Item,
            Self::Search => Reach::Mode,
        }
    }
}

impl Action for InsertAction {
    fn reach(self) -> Reach {
        match self {
            Self::Type(_)
            | Self::Newline
            | Self::NewlineWithoutShift
            | Self::Backspace
            | Self::KillLine
            | Self::EditExternally => Reach::Text,
            Self::Move(_) => Reach::Move,
            Self::Submit => Reach::Session,
        }
    }
}

impl Action for BoxAction {
    fn reach(self) -> Reach {
        match self {
            Self::Vim(
                VimAction::Move(_) | VimAction::Find { .. } | VimAction::RepeatFind { .. },
            ) => Reach::Move,
            Self::Vim(_) | Self::EditExternally => Reach::Text,
            Self::Submit => Reach::Session,
            Self::Leave | Self::Help => Reach::Mode,
        }
    }
}

impl Action for ThreadsAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) => Reach::Move,
            Self::Jump | Self::Leave | Self::Search => Reach::Mode,
            Self::Resolve => Reach::Item,
            Self::Filter => Reach::View,
        }
    }
}

impl Action for TranscriptAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) | Self::PreviousMatch => Reach::Move,
            Self::Insert
            | Self::Back
            | Self::GoHome
            | Self::Help
            | Self::Pane
            | Self::Search
            | Self::OpenWritten => Reach::Mode,
            Self::Artifacts | Self::FullScreen => Reach::View,
            Self::Toggle
            | Self::Approve
            | Self::DenyOrNextMatch
            | Self::Remove
            | Self::EditQueued => Reach::Item,
            Self::Send
            | Self::Fork
            | Self::AutoAccept
            | Self::Queue
            | Self::Interrupt
            | Self::InterruptAndSend
            | Self::ApproveAll => Reach::Session,
        }
    }
}

impl Action for HomeAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) => Reach::Move,
            Self::Open | Self::Filter | Self::Help => Reach::Mode,
            Self::Scope => Reach::View,
        }
    }
}

impl Action for HomeFilterAction {
    fn reach(self) -> Reach {
        match self {
            Self::Type(_) | Self::Backspace => Reach::Text,
            Self::Keep => Reach::Mode,
        }
    }
}

impl Action for SessionListAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) | Self::PreviousMatch => Reach::Move,
            Self::Open | Self::GoHome | Self::Help | Self::Pane | Self::Search => Reach::Mode,
            Self::Approve | Self::DenyOrNextMatch => Reach::Item,
            Self::ApproveAll => Reach::Session,
            Self::Artifacts | Self::FullScreen => Reach::View,
        }
    }
}

impl Action for CommandLineAction {
    fn reach(self) -> Reach {
        match self {
            Self::Type(_) | Self::Backspace => Reach::Text,
            Self::Run => Reach::Mode,
        }
    }
}

impl Action for DisconnectedAction {
    fn reach(self) -> Reach {
        match self {
            Self::Retry => Reach::Mode,
        }
    }
}

impl Action for SignInAction {
    fn reach(self) -> Reach {
        match self {
            Self::Start => Reach::Mode,
        }
    }
}

impl Action for HelpAction {
    fn reach(self) -> Reach {
        match self {
            Self::Move(_) => Reach::Move,
            Self::Close | Self::Search => Reach::Mode,
        }
    }
}

impl Action for ConfirmAction {
    fn reach(self) -> Reach {
        match self {
            Self::Yes => Reach::Quit,
            Self::No => Reach::Mode,
        }
    }
}

impl Action for ConfirmInterruptAction {
    fn reach(self) -> Reach {
        match self {
            Self::Interrupt => Reach::Session,
            Self::Cancel => Reach::Mode,
        }
    }
}

impl Action for ComposerAction {
    fn reach(self) -> Reach {
        match self {
            Self::Edit(action) => action.reach(),
            Self::PickCommand | Self::ArchiveOnFork => Reach::Text,
            Self::NextCommand | Self::PreviousCommand => Reach::Move,
        }
    }
}

#[cfg(test)]
mod tests {

    use std::fmt::Write as _;

    use super::*;

    fn every_row() -> impl Iterator<Item = (Layer, Row)> {
        Layer::ALL
            .into_iter()
            .flat_map(|layer| table_rows(layer).into_iter().map(move |row| (layer, row)))
    }

    fn rows_outside_the_box() -> impl Iterator<Item = (Layer, Row)> {
        every_row().filter(|(layer, _)| !matches!(layer, Layer::BoxNormal | Layer::BoxVisual))
    }

    #[test]
    fn a_letter_in_the_message_box_never_reaches_the_session() {
        for layer in [Layer::BoxNormal, Layer::BoxVisual] {
            for row in table_rows(layer) {
                if row.reach == Reach::Session {
                    assert_eq!(row.keys, [code(KeyCode::Enter)], "{layer:?}");
                }
            }
        }
    }

    fn single_char(row: &Row) -> Option<char> {
        match row.keys {
            [
                Key {
                    code: KeyCode::Char(c),
                    ctrl: false,
                    alt: false,
                },
            ] => Some(*c),
            _ => None,
        }
    }

    #[test]
    fn rule_1_no_table_binds_a_key_the_mode_layer_owns() {
        for (layer, row) in every_row() {
            assert_eq!(
                ModeKey::of(row.keys[0]),
                None,
                "{layer:?} binds {:?}",
                row.keys
            );
        }
    }

    #[test]
    fn rule_1_q_never_quits_and_only_the_quit_question_answers_quit() {
        for (layer, row) in every_row() {
            if single_char(&row) == Some('q') {
                assert_ne!(row.reach, Reach::Quit, "{layer:?}: q quits");
            }
            if row.reach == Reach::Quit {
                assert_eq!(layer, Layer::ConfirmQuit, "{layer:?}: {:?} quits", row.keys);
            }
        }
    }

    #[test]
    fn rule_1_the_mode_layer_keys_are_esc_ctrl_c_and_colon_only() {
        let key = |code, ctrl| Key {
            code,
            ctrl,
            alt: false,
        };
        assert_eq!(ModeKey::of(key(KeyCode::Esc, false)), Some(ModeKey::Escape));
        assert_eq!(
            ModeKey::of(key(KeyCode::Char('c'), true)),
            Some(ModeKey::Interrupt)
        );
        assert_eq!(
            ModeKey::of(key(KeyCode::Char(':'), false)),
            Some(ModeKey::Command)
        );
        for other in [
            key(KeyCode::Char('c'), false),
            key(KeyCode::Char('q'), false),
            key(KeyCode::Esc, true),
            key(KeyCode::Enter, false),
        ] {
            assert_eq!(ModeKey::of(other), None, "{other:?}");
        }
    }

    #[test]
    fn rule_2_a_lowercase_letter_moves_changes_mode_or_acts_on_the_item() {
        for (layer, row) in rows_outside_the_box() {
            if let Some(c) = single_char(&row)
                && c.is_ascii_lowercase()
            {
                assert!(
                    matches!(
                        row.reach,
                        Reach::Move | Reach::Mode | Reach::Item | Reach::View
                    ) || matches!(layer, Layer::ConfirmQuit | Layer::ConfirmInterrupt),
                    "{layer:?}: {c} is {:?}",
                    row.reach
                );
            }
        }
    }

    #[test]
    fn rule_3_a_capital_moves_or_talks_to_the_session() {
        for (layer, row) in rows_outside_the_box() {
            if let Some(c) = single_char(&row)
                && c.is_ascii_uppercase()
            {
                assert!(
                    matches!(row.reach, Reach::Move | Reach::Session),
                    "{layer:?}: {c} is {:?}",
                    row.reach
                );
            }
        }
    }

    #[test]
    fn rule_4_g_and_a_letter_moves_the_keys_and_gg_goes_to_the_top() {
        for (layer, row) in every_row() {
            if let [first, second] = row.keys
                && *first == ch('g')
            {
                let expected = if *second == ch('g') {
                    Reach::Move
                } else {
                    Reach::Mode
                };
                assert_eq!(row.reach, expected, "{layer:?}: g{second:?}");
            }
        }
    }

    #[test]
    fn rule_2_a_doubled_lowercase_letter_acts_on_the_item_under_the_cursor() {
        for (layer, row) in every_row() {
            if let [first, second] = row.keys
                && first == second
                && *first != ch('g')
                && let KeyCode::Char(c) = first.code
                && c.is_ascii_lowercase()
            {
                assert_eq!(row.reach, Reach::Item, "{layer:?}: {c}{c}");
            }
        }
    }

    #[test]
    fn rule_6_one_key_per_action_except_arrow_and_page_aliases() {
        for layer in Layer::ALL {
            let rows = table_rows(layer);
            for (index, row) in rows.iter().enumerate() {
                for other in &rows[index + 1..] {
                    if row.action != other.action {
                        continue;
                    }
                    let alias = |r: &Row| {
                        matches!(
                            r.keys,
                            [Key {
                                code: KeyCode::Up
                                    | KeyCode::Down
                                    | KeyCode::Left
                                    | KeyCode::Right
                                    | KeyCode::PageUp
                                    | KeyCode::PageDown,
                                ..
                            }]
                        )
                    };
                    assert!(
                        alias(row) || alias(other),
                        "{layer:?}: {} is bound to {:?} and {:?}",
                        row.action,
                        row.keys,
                        other.keys
                    );
                }
            }
        }
    }

    #[test]
    fn no_binding_is_bound_twice_or_hidden_behind_a_shorter_one() {
        for layer in Layer::ALL {
            let rows = table_rows(layer);
            for (index, row) in rows.iter().enumerate() {
                for (other_index, other) in rows.iter().enumerate() {
                    if index == other_index {
                        continue;
                    }
                    assert!(
                        !other.keys.starts_with(row.keys),
                        "{layer:?}: {:?} shadows {:?}",
                        row.keys,
                        other.keys
                    );
                }
            }
        }
    }

    #[test]
    fn only_editor_layers_take_text_and_every_binding_has_help() {
        for (layer, row) in every_row() {
            assert!(
                !row.help.is_empty(),
                "{layer:?}: {:?} has no help",
                row.keys
            );
        }
        let takes_text = |layer| match layer {
            Layer::Disconnected => DISCONNECTED_KEYS.text.is_some(),
            Layer::SignIn => SIGN_IN_KEYS.text.is_some(),
            Layer::HomeList => HOME_KEYS.text.is_some(),
            Layer::HomeFilter => HOME_FILTER_KEYS.text.is_some(),
            Layer::SessionList => SESSION_LIST_KEYS.text.is_some(),
            Layer::Transcript => TRANSCRIPT_KEYS.text.is_some(),
            Layer::Composer => COMPOSER_KEYS.text.is_some(),
            Layer::BoxNormal => BOX_NORMAL_KEYS.text.is_some(),
            Layer::BoxVisual => BOX_VISUAL_KEYS.text.is_some(),
            Layer::CommandLine => COMMAND_LINE_KEYS.text.is_some(),
            Layer::Help => HELP_KEYS.text.is_some(),
            Layer::ConfirmQuit => CONFIRM_KEYS.text.is_some(),
            Layer::ConfirmInterrupt => CONFIRM_INTERRUPT_KEYS.text.is_some(),
            Layer::ArtifactList => ARTIFACT_LIST_KEYS.text.is_some(),
            Layer::Document => DOCUMENT_KEYS.text.is_some(),
            Layer::Selecting => SELECTING_KEYS.text.is_some(),
            Layer::CommentEditor => COMMENT_EDITOR_KEYS.text.is_some(),
            Layer::Threads => THREADS_KEYS.text.is_some(),
            Layer::Outline => OUTLINE_KEYS.text.is_some(),
            Layer::Search => SEARCH_KEYS.text.is_some(),
            Layer::OwnerPicker => OWNER_PICKER_KEYS.text.is_some(),
            Layer::Launch => LAUNCH_KEYS.text.is_some(),
            Layer::LaunchDirectory => DIRECTORY_KEYS.text.is_some(),
            Layer::Drafts => DRAFTS_KEYS.text.is_some(),
        };
        for layer in Layer::ALL {
            assert_eq!(takes_text(layer), layer.is_editor(), "{layer:?}");
        }
    }

    #[test]
    fn a_count_repeats_the_motion_and_a_leading_zero_is_not_a_count() {
        let mut seq = KeySeq::default();
        assert_eq!(seq.feed(&TRANSCRIPT_KEYS, ch('1')), Feed::Pending);
        assert_eq!(seq.feed(&TRANSCRIPT_KEYS, ch('0')), Feed::Pending);
        assert_eq!(
            seq.feed(&TRANSCRIPT_KEYS, ch('j')),
            Feed::Act {
                action: TranscriptAction::Move(Motion::Down),
                count: Some(10)
            }
        );
        assert_eq!(seq.feed(&TRANSCRIPT_KEYS, ch('0')), Feed::Unbound(ch('0')));
        assert_eq!(
            seq.feed(&TRANSCRIPT_KEYS, ch('k')),
            Feed::Act {
                action: TranscriptAction::Move(Motion::Up),
                count: None
            }
        );
    }

    #[test]
    fn gg_waits_for_its_second_key_and_a_miss_drops_the_sequence_and_its_count() {
        let mut seq = KeySeq::default();
        assert_eq!(seq.feed(&HOME_KEYS, ch('2')), Feed::Pending);
        assert_eq!(seq.feed(&HOME_KEYS, ch('g')), Feed::Pending);
        assert_eq!(seq.feed(&HOME_KEYS, ch('x')), Feed::Unbound(ch('x')));
        assert_eq!(
            seq.feed(&HOME_KEYS, ch('j')),
            Feed::Act {
                action: HomeAction::Move(Motion::Down),
                count: None
            }
        );
        assert_eq!(seq.feed(&HOME_KEYS, ch('g')), Feed::Pending);
        assert_eq!(
            seq.feed(&HOME_KEYS, ch('g')),
            Feed::Act {
                action: HomeAction::Move(Motion::Top),
                count: None
            }
        );
    }

    #[test]
    fn a_sequence_started_in_one_layer_does_not_finish_in_another() {
        let mut seq = KeySeq::default();
        assert_eq!(seq.feed(&SESSION_LIST_KEYS, ch('g')), Feed::Pending);
        assert_eq!(seq.feed(&TRANSCRIPT_KEYS, ch('h')), Feed::Unbound(ch('h')));
        assert_eq!(seq.feed(&HOME_KEYS, ch('3')), Feed::Pending);
        assert_eq!(
            seq.feed(&TRANSCRIPT_KEYS, ch('j')),
            Feed::Act {
                action: TranscriptAction::Move(Motion::Down),
                count: None
            }
        );
    }

    #[test]
    fn an_editor_takes_printable_characters_as_text_and_digits_as_digits() {
        let mut seq = KeySeq::default();
        for c in ['3', 'j', 'G', ':', 'q'] {
            assert_eq!(
                seq.feed(&COMPOSER_KEYS, ch(c)),
                Feed::Act {
                    action: ComposerAction::Edit(InsertAction::Type(c)),
                    count: None
                }
            );
        }
        assert_eq!(
            seq.feed(&COMPOSER_KEYS, ctrl('x')),
            Feed::Unbound(ctrl('x'))
        );
        assert_eq!(
            seq.feed(&COMPOSER_KEYS, code(KeyCode::Enter)),
            Feed::Act {
                action: ComposerAction::Edit(InsertAction::Submit),
                count: None
            }
        );
    }

    #[test]
    fn motions_clamp_at_both_ends_and_page_by_the_screen() {
        assert_eq!(Motion::Down.apply(0, 0, None, 10), 0);
        assert_eq!(Motion::Down.apply(8, 10, Some(5), 10), 9);
        assert_eq!(Motion::Up.apply(2, 10, Some(5), 10), 0);
        assert_eq!(Motion::Bottom.apply(0, 10, None, 10), 9);
        assert_eq!(Motion::Top.apply(7, 10, None, 10), 0);
        assert_eq!(Motion::HalfDown.apply(0, 100, None, 20), 10);
        assert_eq!(Motion::PageDown.apply(0, 100, Some(2), 20), 40);
        assert_eq!(Motion::PageUp.apply(50, 100, None, 20), 30);
        assert_eq!(Motion::Down.apply(0, 10, Some(u32::MAX), 10), 9);
        assert_eq!(
            Motion::Up.apply(15, 10, None, 10),
            9,
            "a cursor past a shrunk list"
        );
    }

    #[test]
    fn a_count_before_gg_or_g_is_the_row_to_go_to() {
        for motion in [Motion::Top, Motion::Bottom] {
            assert_eq!(motion.apply(7, 10, Some(3), 10), 2);
            assert_eq!(motion.apply(7, 10, Some(1), 10), 0);
            assert_eq!(motion.apply(7, 10, Some(99), 10), 9);
            assert_eq!(
                motion.apply(7, 10, Some(0), 10),
                0,
                "`:0` is the first line"
            );
        }
    }

    #[test]
    fn commands_ignore_case_and_spaces_and_unknown_ones_parse_to_nothing() {
        assert_eq!(Command::parse("q"), Some(Command::Quit));
        assert_eq!(Command::parse(" Quit "), Some(Command::Quit));
        assert_eq!(Command::parse("q!"), Some(Command::ForceQuit));
        assert_eq!(Command::parse("LOGOUT"), Some(Command::Logout));
        assert_eq!(Command::parse("archive"), Some(Command::Archive));
        assert_eq!(Command::parse("delete"), None);
        assert_eq!(Command::parse(""), None);
    }

    #[test]
    fn only_rename_and_set_take_the_rest_of_the_line_and_a_number_is_a_line() {
        assert_eq!(
            Command::parse("rename  Fix the  cookie "),
            Some(Command::Rename("Fix the  cookie".to_owned()))
        );
        assert_eq!(
            Command::parse("rename"),
            Some(Command::Rename(String::new()))
        );
        assert_eq!(Command::parse("q now"), None);
        assert_eq!(
            Command::parse("set nonu rnu!"),
            Some(Command::Set("nonu rnu!".to_owned()))
        );
        assert_eq!(Command::parse(" 12 "), Some(Command::Line(12)));
        assert_eq!(Command::parse("-3"), None);
        assert_eq!(Command::parse("{number}"), None);
    }

    fn notation(keys: &[Key]) -> String {
        keys.iter()
            .map(|key| {
                let name = match key.code {
                    KeyCode::Char(' ') => "Space".to_owned(),
                    KeyCode::Char(c) => c.to_string(),
                    KeyCode::Enter => "Enter".to_owned(),
                    KeyCode::ShiftEnter => "shift+Enter".to_owned(),
                    KeyCode::Esc => "Esc".to_owned(),
                    KeyCode::Backspace => "Backspace".to_owned(),
                    KeyCode::Tab => "Tab".to_owned(),
                    KeyCode::Up => "Up".to_owned(),
                    KeyCode::Down => "Down".to_owned(),
                    KeyCode::Left => "Left".to_owned(),
                    KeyCode::Right => "Right".to_owned(),
                    KeyCode::PageUp => "PageUp".to_owned(),
                    KeyCode::PageDown => "PageDown".to_owned(),
                };
                match (key.ctrl, key.alt) {
                    (true, _) => format!("ctrl-{name}"),
                    (false, true) => format!("alt-{name}"),
                    (false, false) => name,
                }
            })
            .collect()
    }

    fn heading(layer: Layer) -> &'static str {
        match layer {
            Layer::Disconnected => "Server unreachable",
            Layer::SignIn => "Sign in",
            Layer::HomeList => "Home",
            Layer::HomeFilter => "Home filter",
            Layer::SessionList => "Session list",
            Layer::Transcript => "Session transcript",
            Layer::Composer => "Composer (insert mode)",
            Layer::BoxNormal => "Message box (normal mode)",
            Layer::BoxVisual => "Message box (visual mode)",
            Layer::CommandLine => "Command line",
            Layer::Help => "Key help",
            Layer::ConfirmQuit => "Quit question",
            Layer::ConfirmInterrupt => "Interrupt question",
            Layer::ArtifactList => "Artifact list",
            Layer::Document => "Artifact viewer",
            Layer::Selecting => "Block selection",
            Layer::CommentEditor => "Comment editor (insert mode)",
            Layer::Threads => "Comments column",
            Layer::Outline => "Outline",
            Layer::Search => "Search",
            Layer::OwnerPicker => "Owner picker",
            Layer::Launch => "Launch",
            Layer::LaunchDirectory => "Launch directory",
            Layer::Drafts => "Drafts",
        }
    }

    fn section(layer: Layer) -> String {
        let mut actions: Vec<(String, Vec<String>, &str)> = Vec::new();
        for row in table_rows(layer) {
            let keys = format!("`{}`", notation(row.keys));
            match actions
                .iter_mut()
                .find(|(action, ..)| *action == row.action)
            {
                Some((_, all, _)) => all.push(keys),
                None => actions.push((row.action, vec![keys], row.help)),
            }
        }
        let mut out = format!("## {}\n\n| Keys | Action |\n|---|---|\n", heading(layer));
        if layer.is_editor() {
            out.push_str("| Any character | Type it |\n");
        }
        for (_, keys, help) in actions {
            let _ = writeln!(out, "| {} | {help} |", keys.join(", "));
        }
        out
    }

    fn commands_section() -> String {
        let mut out = String::from("## Commands\n\n| Command | Action |\n|---|---|\n");
        for binding in COMMANDS {
            let names: Vec<String> = binding.names.iter().map(|n| format!("`:{n}`")).collect();
            let _ = writeln!(out, "| {} | {} |", names.join(", "), binding.help);
        }
        out
    }

    #[test]
    fn docs_keys_md_lists_exactly_the_bound_keys_and_commands() {
        let doc = include_str!("../../docs/keys.md");
        for expected in Layer::ALL
            .map(section)
            .into_iter()
            .chain([commands_section()])
        {
            assert!(
                doc.contains(&expected),
                "docs/keys.md is out of date with the key tables; it should hold:\n\n{expected}"
            );
        }
        let sections = doc.matches("\n## ").count();
        assert_eq!(
            sections,
            Layer::ALL.len() + 5,
            "one section per layer, plus the rules, the line numbers, the mode keys, the two sides, and the commands"
        );
    }
}
