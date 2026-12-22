use std::borrow::Cow;
use std::collections::BTreeSet;
use std::sync::Arc;

use openlayer_client::view::{
    Artifact, ArtifactId, Decision, ItemKey, PermissionsMode, QueuedMessage, Session,
    SessionStatus, SessionView, SlashCommand, ToolCall, ToolOutcome, TranscriptItem, Turn,
};
use openlayer_client::{
    ApprovalId, Delivery, EventId, ForkDraft, ForkPoint, ForkRefused, QueuedMessageId, SessionId,
    SessionPatch, SessionTarget, SubmitRefused,
};

use super::{
    App, Client, Flow, Interrupting, Notice, Overlay, Refused, Screen, Submitted, TaskScreen,
    leave_screen,
};
use crate::artifact::{self, ArtifactPane, PaneFocus};
use crate::editor::Editor;
use crate::keys::{ComposerAction, ConfirmInterruptAction, Layer, Motion, TranscriptAction};
use crate::message_box;
use crate::transcript_search::{Nothing, TranscriptSearch};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionMode {
    Normal,
    Insert,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TranscriptCursor {
    Entering,
    Tail,
    At(ItemKey),
    Queued(QueuedMessageId),
}

#[derive(Debug, Default)]
pub struct Composer {
    draft: Box<Editor>,
    /// Text for something other than a new message. It leaves the draft as it was.
    aside: Option<Aside>,
    /// The slash command chosen in the menu, an index into what the typed `/` word matches;
    /// back to the first whenever the text changes.
    command: usize,
}

#[derive(Debug)]
struct Aside {
    purpose: Purpose,
    editor: Box<Editor>,
}

#[derive(Debug)]
enum Purpose {
    EditQueued(QueuedMessageId),
    Fork(Fork),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fork {
    at: EventId,
    pub archive_source: bool,
}

impl Composer {
    pub fn editor(&self) -> &Editor {
        self.aside
            .as_ref()
            .map_or(&self.draft, |aside| &aside.editor)
    }

    pub(crate) fn editor_mut(&mut self) -> &mut Editor {
        match &mut self.aside {
            Some(aside) => &mut aside.editor,
            None => &mut self.draft,
        }
    }

    pub fn command(&self) -> usize {
        self.command
    }

    pub fn typed(&self) -> &str {
        &self.text()[..self.editor().cursor()]
    }

    fn complete(&mut self, inserted: &str) {
        let Some((query, _)) = openlayer_client::view::typed_slash_query(self.typed()) else {
            return;
        };
        let start = self.editor().cursor() - query.len() - 1;
        self.editor_mut()
            .replace_before_cursor(start, &format!("{inserted} "));
        self.command = 0;
    }

    pub fn editing(&self) -> Option<&str> {
        match &self.aside.as_ref()?.purpose {
            Purpose::EditQueued(message) => Some(message.as_str()),
            Purpose::Fork(_) => None,
        }
    }

    pub fn forking(&self) -> Option<&Fork> {
        match &self.aside.as_ref()?.purpose {
            Purpose::Fork(fork) => Some(fork),
            Purpose::EditQueued(_) => None,
        }
    }

    fn start_edit(&mut self, message: QueuedMessageId, text: &str) {
        self.set_aside(Purpose::EditQueued(message), text);
    }

    fn start_fork(&mut self, at: EventId, archive_source: bool, text: &str) {
        self.set_aside(Purpose::Fork(Fork { at, archive_source }), text);
    }

    fn set_aside(&mut self, purpose: Purpose, text: &str) {
        let editor = Box::new(Editor::with_text(text));
        self.aside = Some(Aside { purpose, editor });
    }

    pub(super) fn cancel_aside(&mut self) {
        self.aside = None;
    }

    /// Below what is written already.
    pub(super) fn append(&mut self, text: &str) {
        let mut whole = self.draft.text().to_owned();
        if !whole.is_empty() {
            whole.push_str("\n\n");
        }
        whole.push_str(text);
        *self.draft = Editor::with_text(&whole);
    }

    pub(super) fn reset_menu(&mut self) {
        self.command = 0;
    }

    /// Moves through the slash command menu, or completes the word with the chosen one.
    pub(super) fn menu(&mut self, action: ComposerAction, commands: &[SlashCommand]) {
        let last = commands.len().saturating_sub(1);
        match action {
            ComposerAction::NextCommand if self.command >= last => self.command = 0,
            ComposerAction::NextCommand => self.command += 1,
            ComposerAction::PreviousCommand if self.command == 0 => self.command = last,
            ComposerAction::PreviousCommand => self.command -= 1,
            ComposerAction::PickCommand => {
                if let Some(command) = commands.get(self.command) {
                    self.complete(command.inserted());
                }
            }
            ComposerAction::Edit(_) | ComposerAction::ArchiveOnFork => {}
        }
    }

    pub(super) fn is_blank(&self) -> bool {
        self.draft.is_empty() && self.aside.is_none()
    }

    fn fork_draft(&self) -> Option<ForkDraft> {
        let Fork { at, archive_source } = self.forking()?.clone();
        Some(ForkDraft {
            at,
            text: self.text().to_owned(),
            archive_source,
        })
    }

    pub fn take(&mut self) -> String {
        std::mem::take(&mut self.draft).text().to_owned()
    }

    pub fn restore(&mut self, text: &str) -> bool {
        let above_draft = !self.draft.is_empty();
        if above_draft {
            self.draft.prepend(text);
        } else {
            *self.draft = Editor::with_text(text);
        }
        above_draft
    }

    pub fn text(&self) -> &str {
        self.editor().text()
    }
}

#[derive(Debug)]
pub struct SessionScreen {
    pub target: SessionTarget,
    pub mode: SessionMode,
    pub cursor: TranscriptCursor,
    pub composer: Composer,
    pub expanded: BTreeSet<ItemKey>,
    pub artifacts: ArtifactPane,
    pub pane: PaneFocus,
    pub search: Option<Box<TranscriptSearch>>,
    pub(super) list_search: Option<String>,
    pub place: Option<Place>,
}

impl SessionScreen {
    pub fn open(target: SessionTarget) -> Self {
        Self {
            target,
            mode: SessionMode::Normal,
            cursor: TranscriptCursor::Entering,
            composer: Composer::default(),
            expanded: BTreeSet::new(),
            artifacts: ArtifactPane::default(),
            pane: PaneFocus::Main,
            search: None,
            list_search: None,
            place: None,
        }
    }

    /// Puts the cursor there, where the view then places it.
    pub(super) fn go(&mut self, cursor: TranscriptCursor) {
        self.cursor = cursor;
        self.place = None;
    }

    pub fn layer(&self) -> Layer {
        match (self.pane, self.mode) {
            (PaneFocus::Artifact, _) => self.artifacts.layer(),
            (PaneFocus::Main, SessionMode::Normal) => Layer::Transcript,
            (PaneFocus::Main, SessionMode::Insert) => {
                message_box::layer(self.composer.editor(), Layer::Composer)
            }
        }
    }

    fn approval_target(&self, client: &Client) -> Option<ApprovalId> {
        let view = client.session_view(&self.target);
        if let TranscriptCursor::At(key) = &self.cursor
            && let Some(TranscriptItem::Tool(call)) = item_at(view.turns(), key)
            && let ToolOutcome::NeedsApproval { approval, .. } = &call.outcome
        {
            return Some(approval.clone());
        }
        view.pending_approvals().first().map(|a| a.id.clone())
    }

    fn cursor_key<'a>(&'a self, turns: &'a [Arc<Turn>]) -> Option<&'a ItemKey> {
        match &self.cursor {
            TranscriptCursor::At(key) => Some(key),
            TranscriptCursor::Tail => turns.iter().rev().find_map(|turn| turn.keys.last()),
            TranscriptCursor::Entering | TranscriptCursor::Queued(_) => None,
        }
    }

    fn queued_target(&self, client: &Client) -> Option<QueuedMessageId> {
        let TranscriptCursor::Queued(id) = &self.cursor else {
            return None;
        };
        let view = client.session_view(&self.target);
        view.queued()
            .iter()
            .any(|message| message.id == *id)
            .then(|| id.clone())
    }
}

fn item_at<'a>(turns: &'a [Arc<Turn>], key: &ItemKey) -> Option<&'a TranscriptItem> {
    turns.iter().find_map(|turn| {
        let index = turn.keys.iter().position(|k| k == key)?;
        turn.items.get(index)
    })
}

pub(super) fn key_of_approval(turns: &[Arc<Turn>], approval: &ApprovalId) -> Option<ItemKey> {
    turns.iter().find_map(|turn| {
        turn.items.iter().zip(&turn.keys).find_map(|(item, key)| match item {
            TranscriptItem::Tool(call)
                if matches!(&call.outcome, ToolOutcome::NeedsApproval { approval: a, .. } if a == approval) =>
            {
                Some(key.clone())
            }
            _ => None,
        })
    })
}

pub struct Stops<'a> {
    turns: &'a [Arc<Turn>],
    /// Turns before this one are compacted (they are always a prefix).
    pub first_open: usize,
    live: bool,
    pub queue: Vec<Cow<'a, QueuedMessage>>,
}

impl<'a> Stops<'a> {
    pub fn of(view: &SessionView<'a>) -> Self {
        let turns = view.turns();
        Self {
            turns,
            first_open: turns
                .iter()
                .position(|turn| !turn.compacted)
                .unwrap_or(turns.len()),
            live: !view.live_blocks().is_empty() || view.writes().next().is_some(),
            queue: view.queued(),
        }
    }

    pub fn len(&self) -> usize {
        self.transcript() + self.queue.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn item(&self, turn: usize, item: usize) -> usize {
        let before = self.turns.get(self.first_open..turn).unwrap_or_default();
        usize::from(self.first_open > 0)
            + before.iter().map(|turn| turn.items.len()).sum::<usize>()
            + item
    }

    pub fn live(&self) -> usize {
        self.item(self.turns.len(), 0)
    }

    pub fn queued(&self, index: usize) -> usize {
        self.transcript() + index
    }

    fn transcript(&self) -> usize {
        self.live() + usize::from(self.live)
    }

    pub fn index(&self, cursor: &TranscriptCursor) -> usize {
        let tail = self.tail();
        match cursor {
            TranscriptCursor::At(key) => self.find(key).map_or(tail, |(turn, item)| {
                if turn < self.first_open {
                    0
                } else {
                    self.item(turn, item)
                }
            }),
            TranscriptCursor::Queued(id) => self
                .queue
                .iter()
                .position(|message| message.id == *id)
                .map_or(tail, |index| self.queued(index)),
            TranscriptCursor::Entering | TranscriptCursor::Tail => tail,
        }
    }

    /// Or of the first item after it when it left the transcript.
    pub fn find(&self, key: &ItemKey) -> Option<(usize, usize)> {
        self.turns
            .iter()
            .enumerate()
            .find_map(|(turn, of)| Some((turn, of.keys.iter().position(|k| k >= key)?)))
    }

    fn tail(&self) -> usize {
        self.transcript().saturating_sub(1)
    }

    /// The first stop, at its top.
    fn first(&self) -> TranscriptCursor {
        self.item_at_stop(0)
            .map_or_else(|| self.cursor(0), |key| TranscriptCursor::At(key.clone()))
    }

    fn item_at_stop(&self, index: usize) -> Option<&'a ItemKey> {
        let folded = usize::from(self.first_open > 0);
        match index.checked_sub(folded) {
            None => self.turns.iter().find_map(|turn| turn.keys.first()),
            Some(open) => {
                let mut items = self.turns[self.first_open..].iter().flat_map(|t| &t.keys);
                items.nth(open)
            }
        }
    }

    /// The last one above the queue is the tail, which follows new items.
    fn cursor(&self, index: usize) -> TranscriptCursor {
        if let Some(queued) = index.checked_sub(self.transcript()) {
            return self
                .queue
                .get(queued)
                .map_or(TranscriptCursor::Tail, |message| {
                    TranscriptCursor::Queued(message.id.clone())
                });
        }
        if index + 1 == self.transcript() {
            return TranscriptCursor::Tail;
        }
        self.item_at_stop(index)
            .map_or(TranscriptCursor::Tail, |key| {
                TranscriptCursor::At(key.clone())
            })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    row: isize,
    rows: usize,
    width: usize,
}

impl Place {
    /// The row to start it on now that it has `rows` at `width`. At another width, as after `f`,
    /// the same part of its text is at the top of the screen.
    pub fn row_at(self, rows: usize, width: usize) -> isize {
        if self.row >= 0 || self.width == width || self.rows == 0 {
            return self.row;
        }
        self.row.saturating_mul(signed(rows)) / signed(self.rows)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranscriptFrame {
    pub width: usize,
    pub height: usize,
    pub stops: Vec<ShownStop>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShownStop {
    pub stop: usize,
    /// Negative above the screen.
    pub row: isize,
    /// The blank row after its text included.
    pub rows: usize,
}

impl ShownStop {
    fn end(self) -> isize {
        self.row.saturating_add(signed(self.rows))
    }

    fn text_end(self) -> isize {
        self.end() - 1
    }
}

fn signed(rows: usize) -> isize {
    isize::try_from(rows).unwrap_or(isize::MAX)
}

/// Rows a screen keeps of the one before it, as vim does, so a reader sees where they were.
const PAGE_OVERLAP: usize = 2;

/// `ctrl-d`, `ctrl-u`, `ctrl-f`, and `ctrl-b` scroll by rows, through an item taller than the
/// screen too. The cursor goes to an item on both the old screen and the new one, whose place on
/// the new one is therefore known, and which shows there, as `y` and `n` act on it.
fn turn_page(app: &mut App, motion: Motion, count: Option<u32>) {
    let page = app.page();
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let stops = Stops::of(&app.client.session_view(&screen.target));
    let at = stops.index(&screen.cursor);
    // Rows past the screen are unknown, so a count moves by the items this screen shows.
    let Some(frame) = app.transcript_frame.as_ref().filter(|_| count.is_none()) else {
        let shown = app.transcript_frame.as_ref().map(|frame| frame.stops.len());
        let page = shown.unwrap_or(page);
        screen.go(stops.cursor(motion.apply(at, stops.len(), count, page)));
        return;
    };
    let height = signed(frame.height);
    let rows = match motion {
        Motion::HalfDown | Motion::HalfUp => height / 2,
        _ => height - signed(PAGE_OVERLAP),
    }
    .max(1);
    let (stop, row) = if matches!(motion, Motion::HalfDown | Motion::PageDown) {
        let tail = stops.tail();
        if at > tail {
            return;
        }
        let at_end = |last: &ShownStop| last.stop == tail && last.end() <= height;
        if frame.stops.last().is_none_or(at_end) {
            screen.go(stops.cursor(tail));
            return;
        }
        let shows = |shown: &&ShownStop| shown.text_end() > rows;
        let first = frame.stops.iter().find(shows).or(frame.stops.last());
        first.map_or((at, 0), |shown| (shown.stop, shown.row - rows))
    } else {
        match frame.stops.first() {
            Some(&ShownStop { stop, row, .. }) if stop > 0 || row < 0 => (stop, row + rows),
            _ => {
                screen.go(stops.first());
                return;
            }
        }
    };
    screen.cursor = stops.item_at_stop(stop).map_or_else(
        || stops.cursor(stop),
        |key| TranscriptCursor::At(key.clone()),
    );
    let shown = frame.stops.iter().find(|shown| shown.stop == stop);
    screen.place = Some(Place {
        row,
        rows: shown.map_or(0, |shown| shown.rows),
        width: frame.width,
    });
}

pub(super) fn run_search(app: &mut App, query: String) {
    leave_composer(app);
    if let Screen::Session(screen) = &mut app.screen {
        screen.search = Some(Box::new(TranscriptSearch::new(query)));
    }
    go_to_match(app, true, None);
}

fn go_to_match(app: &mut App, forward: bool, count: Option<u32>) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let view = app.client.session_view(&screen.target);
    let cursor = match &screen.cursor {
        TranscriptCursor::At(key) => Some(key),
        TranscriptCursor::Entering | TranscriptCursor::Tail | TranscriptCursor::Queued(_) => None,
    };
    let Some(search) = &mut screen.search else {
        app.notify(Notice::Refused(Refused::NoSearch));
        return;
    };
    let notice = match search.step(view.turns(), cursor, forward, count) {
        Ok((key, wrapped)) => {
            if matches!(
                item_at(view.turns(), &key),
                Some(TranscriptItem::Tool(_) | TranscriptItem::Thinking { .. })
            ) {
                screen.expanded.insert(key.clone());
            }
            screen.go(TranscriptCursor::At(key));
            if !wrapped {
                return;
            }
            Notice::SearchWrapped { forward }
        }
        Err(Nothing::Found) => Notice::Refused(Refused::NoMatch(search.query().to_owned())),
        Err(Nothing::Folded) => {
            Notice::Refused(Refused::OnlyFoldedMatch(search.query().to_owned()))
        }
    };
    app.notify(notice);
}

pub(super) fn transcript(app: &mut App, action: TranscriptAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let Screen::Session(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    match action {
        TranscriptAction::Move(
            motion @ (Motion::HalfDown | Motion::HalfUp | Motion::PageDown | Motion::PageUp),
        ) => turn_page(app, motion, count),
        TranscriptAction::Move(motion) => {
            let stops = Stops::of(&app.client.session_view(&screen.target));
            let at = stops.index(&screen.cursor);
            let to = motion.apply(at, stops.len(), count, page);
            // The only item is the tail too, which shows its end.
            screen.go(if motion == Motion::Top && to == 0 {
                stops.first()
            } else {
                stops.cursor(to)
            });
        }
        TranscriptAction::Insert => {
            screen.mode = SessionMode::Insert;
            screen.composer.editor_mut().start_insert();
        }
        TranscriptAction::Toggle => {
            screen.place = None;
            let turns = app.client.session_view(&screen.target).turns();
            if let Some(key) = screen.cursor_key(turns).cloned()
                && matches!(
                    item_at(turns, &key),
                    Some(TranscriptItem::Tool(_) | TranscriptItem::Thinking { .. })
                )
                && !screen.expanded.remove(&key)
            {
                screen.expanded.insert(key);
            }
        }
        TranscriptAction::Send => match screen.queued_target(&app.client) {
            Some(queued) => send_queued_now(app, queued),
            None if screen.composer.forking().is_some() => fork(app),
            // On a session whose create is unresolved there is nothing else to send to.
            None if app.client.create_again(&screen.target.session) => {}
            None => {
                submit(app, Delivery::Send);
            }
        },
        TranscriptAction::Fork => start_fork(app),
        TranscriptAction::Remove => match screen.queued_target(&app.client) {
            Some(queued) => {
                let target = screen.target.clone();
                screen.go(past_queued(&app.client, &target, &queued));
                if let Err(refused) = app.client.remove_queued(target, &queued) {
                    app.notify(Notice::Refused(Refused::Queued(refused)));
                }
            }
            None => app.notify(Notice::Refused(Refused::NoQueuedMessage)),
        },
        TranscriptAction::Queue => {
            submit(app, Delivery::Queue);
        }
        TranscriptAction::Interrupt => {
            let target = screen.target.clone();
            app.client.interrupt(target);
        }
        TranscriptAction::InterruptAndSend => interrupt_and_send(app),
        TranscriptAction::Approve => answer(app, Decision::Approve),
        TranscriptAction::DenyOrNextMatch if screen.search.is_some() => {
            go_to_match(app, true, count);
        }
        TranscriptAction::PreviousMatch => go_to_match(app, false, count),
        TranscriptAction::DenyOrNextMatch => answer(app, Decision::Deny),
        TranscriptAction::ApproveAll => {
            let target = screen.target.clone();
            approve_all(app, target);
        }
        TranscriptAction::Back => {
            let task = screen.target.task.clone();
            let session = screen.target.session.clone();
            let search = screen.list_search.take();
            leave_screen(app);
            let mut list = TaskScreen::with_cursor_on(task, session);
            list.search = search;
            app.screen = Screen::Task(list);
        }
        TranscriptAction::GoHome => {
            leave_screen(app);
        }
        TranscriptAction::Help => {
            app.overlay = Some(Overlay::help(Layer::Transcript));
        }
        TranscriptAction::Pane => artifact::enter(app),
        TranscriptAction::FullScreen => artifact::full_screen(app),
        TranscriptAction::Artifacts => crate::artifact::show_list(app),
        TranscriptAction::Search => artifact::open_search(app),
        TranscriptAction::OpenWritten => open_written(app),
        TranscriptAction::EditQueued => edit_queued(app),
        TranscriptAction::AutoAccept => toggle_auto_accept(app),
    }
    Flow::Continue
}

/// Opens `target` as it was left, in place of the screen shown now.
pub(super) fn open(app: &mut App, target: SessionTarget) {
    leave_screen(app);
    let mut opened = SessionScreen::open(target);
    if let Some(pane) = app.panes.remove(&opened.target.session) {
        opened.artifacts = pane;
    }
    if let Some(draft) = app.drafts.remove(&opened.target.session) {
        opened.composer = draft;
    }
    app.screen = Screen::Session(opened);
}

pub(super) fn shows(app: &App, session: &SessionId) -> bool {
    matches!(&app.screen, Screen::Session(screen) if &screen.target.session == session)
}

/// Where text for `target` goes: its composer, on screen or kept for when it is opened.
pub(super) fn composer_of<'a>(app: &'a mut App, target: &SessionTarget) -> &'a mut Composer {
    match &mut app.screen {
        Screen::Session(screen) if &screen.target == target => &mut screen.composer,
        Screen::Home | Screen::Task(_) | Screen::Session(_) | Screen::Launch(_) => {
            app.drafts.entry(target.session.clone()).or_default()
        }
    }
}

/// What was typed for a session that is not on screen.
pub(super) fn take_kept(app: &mut App, session: &SessionId) -> String {
    app.drafts
        .remove(session)
        .map(|mut composer| composer.take())
        .unwrap_or_default()
}

fn start_fork(app: &mut App) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let turns = app.client.session_view(&screen.target).turns();
    let point = screen
        .cursor_key(turns)
        .ok_or(ForkRefused::NotUserMessage)
        .and_then(|key| app.client.fork_point(&screen.target, key));
    match point {
        Ok(ForkPoint { at, text }) => {
            screen.composer.start_fork(at, false, &text);
            screen.mode = SessionMode::Insert;
        }
        Err(refused) => app.notify(Notice::Refused(Refused::Fork(refused))),
    }
}

/// A refused fork stays open, so its text is not lost.
fn fork(app: &mut App) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let Some(draft) = screen.composer.fork_draft() else {
        return;
    };
    match app.client.fork(&screen.target, &draft) {
        Ok(created) => {
            screen.composer.cancel_aside();
            screen.mode = SessionMode::Normal;
            open(app, created);
        }
        Err(refused) => app.notify(Notice::Refused(Refused::Fork(refused))),
    }
}

/// The session `fork` was never created, so its screen gives way to the one it came from. The
/// text goes back to the fork it was typed in, or above the draft when another one is open.
pub(super) fn fork_refused(
    app: &mut App,
    source: &SessionTarget,
    fork: &SessionId,
    draft: &ForkDraft,
) {
    let shown = shows(app, fork);
    if shown {
        open(app, source.clone());
    }
    let typed_since = take_kept(app, fork);
    let composer = composer_of(app, source);
    if !typed_since.is_empty() {
        composer.restore(&typed_since);
    }
    if composer.aside.is_none() {
        composer.start_fork(draft.at.clone(), draft.archive_source, &draft.text);
    } else {
        composer.restore(&draft.text);
    }
    if shown && let Screen::Session(screen) = &mut app.screen {
        screen.mode = SessionMode::Insert;
    }
}

fn edit_queued(app: &mut App) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let Some(queued) = screen.queued_target(&app.client) else {
        app.notify(Notice::Refused(Refused::NoQueuedMessageToEdit));
        return;
    };
    let text = app
        .client
        .session_view(&screen.target)
        .queued()
        .iter()
        .find(|message| message.id == queued)
        .map(|message| message.content.clone())
        .unwrap_or_default();
    screen.composer.start_edit(queued, &text);
    screen.mode = SessionMode::Insert;
}

fn toggle_auto_accept(app: &mut App) {
    update_session(app, |session| {
        let mode = if session.permissions_mode == PermissionsMode::AcceptEdits {
            PermissionsMode::Default
        } else {
            PermissionsMode::AcceptEdits
        };
        Some(SessionPatch {
            permissions_mode: Some(mode),
            ..SessionPatch::default()
        })
    });
}

fn update_session(app: &mut App, change: impl FnOnce(&Session) -> Option<SessionPatch>) {
    let Screen::Session(screen) = &app.screen else {
        app.notify(Notice::Refused(Refused::NoSessionOpen));
        return;
    };
    let target = screen.target.clone();
    let Some(session) = app.client.session_view(&target).session() else {
        app.notify(Notice::Refused(Refused::SessionLoading));
        return;
    };
    if let Some(patch) = change(&session) {
        app.client.update_session(target, patch);
    }
}

pub(super) fn toggle_bypass(app: &mut App) {
    update_session(app, |session| {
        let mode = if session.permissions_mode == PermissionsMode::Bypass {
            PermissionsMode::Default
        } else {
            PermissionsMode::Bypass
        };
        Some(SessionPatch {
            permissions_mode: Some(mode),
            ..SessionPatch::default()
        })
    });
}

pub(super) fn set_archived(app: &mut App, archived: bool) {
    update_session(app, |_| {
        Some(SessionPatch {
            archived: Some(archived),
            ..SessionPatch::default()
        })
    });
}

pub(super) fn rename(app: &mut App, title: String) {
    if title.is_empty() {
        app.notify(Notice::Refused(Refused::NoTitle));
        return;
    }
    update_session(app, |_| {
        Some(SessionPatch {
            title: Some(title),
            ..SessionPatch::default()
        })
    });
}

fn open_written(app: &mut App) {
    let Screen::Session(screen) = &app.screen else {
        return;
    };
    let turns = app.client.session_view(&screen.target).turns();
    let call = screen
        .cursor_key(turns)
        .and_then(|key| item_at(turns, key))
        .and_then(|item| match item {
            TranscriptItem::Tool(call) => Some(call),
            _ => None,
        });
    let slug = app
        .client
        .task_view(&screen.target.task)
        .task
        .and_then(|task| task.slug.clone());
    let artifacts = app.client.task_artifacts(&screen.target.task);
    let written = call
        .zip(slug)
        .and_then(|(call, slug)| written_artifact(call, &slug, &artifacts));
    match written {
        Some(artifact) => crate::artifact::open(app, artifact),
        None => app.notify(Notice::Refused(Refused::NothingToOpen)),
    }
}

pub fn written_artifact(
    call: &ToolCall,
    slug: &str,
    artifacts: &[&Artifact],
) -> Option<ArtifactId> {
    let path = call.written_path()?;
    let mut matches = artifacts.iter().filter(|artifact| {
        let suffix = format!(".openlayer/tasks/{slug}/{}", artifact.file_name);
        path == suffix || path.ends_with(&format!("/{suffix}"))
    });
    let artifact = matches.next()?;
    matches.next().is_none().then(|| artifact.id.clone())
}

fn interrupt_and_send(app: &mut App) {
    let Screen::Session(screen) = &app.screen else {
        return;
    };
    let view = app.client.session_view(&screen.target);
    let working = view.session().is_some_and(|session| {
        matches!(
            session.status,
            SessionStatus::Running | SessionStatus::WaitingForUsageLimit
        )
    });
    if !working {
        app.notify(Notice::Refused(Refused::NothingToInterrupt));
        return;
    }
    let subagents = view.running_subagents();
    if !subagents.is_empty() && !screen.composer.text().trim().is_empty() {
        app.overlay = Some(Overlay::ConfirmInterrupt {
            subagents,
            then: Interrupting::SendDraft,
        });
    } else {
        submit(app, Delivery::InterruptAndSend);
    }
}

pub(super) fn confirm_interrupt(app: &mut App, action: ConfirmInterruptAction) -> Flow {
    let Some(Overlay::ConfirmInterrupt { then, .. }) = app.overlay.take() else {
        return Flow::Continue;
    };
    match (action, then) {
        (ConfirmInterruptAction::Interrupt, Interrupting::SendDraft) => {
            submit(app, Delivery::InterruptAndSend);
        }
        (ConfirmInterruptAction::Interrupt, Interrupting::SendQueued(queued)) => {
            deliver_queued_now(app, &queued);
        }
        (ConfirmInterruptAction::Cancel, _) => {}
    }
    Flow::Continue
}

fn send_queued_now(app: &mut App, queued: QueuedMessageId) {
    let Screen::Session(screen) = &app.screen else {
        return;
    };
    let subagents = app.client.session_view(&screen.target).running_subagents();
    if subagents.is_empty() {
        deliver_queued_now(app, &queued);
    } else {
        app.overlay = Some(Overlay::ConfirmInterrupt {
            subagents,
            then: Interrupting::SendQueued(queued),
        });
    }
}

fn deliver_queued_now(app: &mut App, queued: &QueuedMessageId) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let target = screen.target.clone();
    screen.go(past_queued(&app.client, &target, queued));
    if let Err(refused) = app.client.send_queued_now(target, queued) {
        app.notify(Notice::Refused(Refused::Queued(refused)));
    }
}

fn past_queued(
    client: &Client,
    target: &SessionTarget,
    queued: &QueuedMessageId,
) -> TranscriptCursor {
    let view = client.session_view(target);
    let messages = view.queued();
    let Some(index) = messages.iter().position(|message| message.id == *queued) else {
        return TranscriptCursor::Tail;
    };
    messages
        .get(index + 1)
        .or_else(|| index.checked_sub(1).and_then(|before| messages.get(before)))
        .map_or(TranscriptCursor::Tail, |message| {
            TranscriptCursor::Queued(message.id.clone())
        })
}

pub(super) fn composer(app: &mut App, action: ComposerAction) -> Flow {
    let commands = match action {
        ComposerAction::NextCommand
        | ComposerAction::PreviousCommand
        | ComposerAction::PickCommand => slash_commands(app),
        ComposerAction::Edit(_) | ComposerAction::ArchiveOnFork => Vec::new(),
    };
    let composer = match &mut app.screen {
        Screen::Session(screen) => &mut screen.composer,
        Screen::Launch(screen) => &mut screen.composer,
        Screen::Home | Screen::Task(_) => return Flow::Continue,
    };
    match action {
        ComposerAction::Edit(action) => {
            composer.reset_menu();
            return message_box::insert(app, action);
        }
        ComposerAction::ArchiveOnFork => {
            if let Some(Aside {
                purpose: Purpose::Fork(fork),
                ..
            }) = &mut composer.aside
            {
                fork.archive_source = !fork.archive_source;
            } else {
                app.notify(Notice::Refused(Refused::NotForking));
            }
        }
        ComposerAction::NextCommand
        | ComposerAction::PreviousCommand
        | ComposerAction::PickCommand => composer.menu(action, &commands),
    }
    Flow::Continue
}

fn slash_commands(app: &App) -> Vec<SlashCommand> {
    match &app.screen {
        Screen::Session(screen) => app
            .client
            .session_view(&screen.target)
            .slash_commands(screen.composer.typed()),
        Screen::Launch(screen) => {
            let plan = app.client.launch_plan(screen.choices());
            screen.slash_commands(&app.client, plan.as_ref())
        }
        Screen::Home | Screen::Task(_) => Vec::new(),
    }
}

/// What is typed next would otherwise run as the transcript's keys.
pub(super) fn submit_composer(app: &mut App) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    if screen.composer.editing().is_some() {
        save_edit(app);
    } else if screen.composer.forking().is_some() {
        fork(app);
    } else if screen.composer.text().trim().is_empty() {
        let refused = Refused::Submit(openlayer_client::SubmitRefused::Empty);
        app.notify(Notice::Refused(refused));
    } else if submit(app, Delivery::Send)
        && let Screen::Session(screen) = &mut app.screen
    {
        screen.mode = SessionMode::Normal;
    }
}

pub(super) fn leave_composer(app: &mut App) {
    if let Screen::Session(screen) = &mut app.screen {
        screen.mode = SessionMode::Normal;
        screen.composer.cancel_aside();
    }
}

/// A refused edit stays open, so its text is not lost.
fn save_edit(app: &mut App) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let Some(Aside {
        purpose: Purpose::EditQueued(message),
        editor,
    }) = &screen.composer.aside
    else {
        return;
    };
    let edited = app
        .client
        .edit_queued(screen.target.clone(), message, editor.text().to_owned());
    match edited {
        Ok(_) => {
            screen.composer.cancel_aside();
            screen.mode = SessionMode::Normal;
        }
        Err(refused) => app.notify(Notice::Refused(Refused::Queued(refused))),
    }
}

fn submit(app: &mut App, delivery: Delivery) -> bool {
    let Screen::Session(screen) = &mut app.screen else {
        return false;
    };
    let text = screen.composer.take();
    match app.client.submit(screen.target.clone(), text, delivery) {
        Ok(Submitted::Sending(_)) => screen.go(TranscriptCursor::Tail),
        Ok(Submitted::DeniedApproval { .. }) => {}
        Err(refused) => {
            match &refused {
                SubmitRefused::Empty => {}
                SubmitRefused::CannotDeliver { text }
                | SubmitRefused::NoPromptAccess { text }
                | SubmitRefused::NotLoaded { text }
                | SubmitRefused::HostOffline { text } => {
                    screen.composer.restore(text);
                }
            }
            app.notify(Notice::Refused(Refused::Submit(refused)));
            return false;
        }
    }
    true
}

pub(super) fn approve_all(app: &mut App, target: SessionTarget) {
    let results = app.client.approve_all(target);
    if results.is_empty() {
        app.notify(Notice::Refused(Refused::NothingWaits));
    } else if let Some(refused) = results.into_iter().find_map(Result::err) {
        app.notify(Notice::Refused(Refused::Answer(refused)));
    }
}

fn answer(app: &mut App, decision: Decision) {
    let Screen::Session(screen) = &app.screen else {
        return;
    };
    let Some(approval) = screen.approval_target(&app.client) else {
        app.notify(Notice::Refused(Refused::NothingWaits));
        return;
    };
    let target = screen.target.clone();
    answer_approval(app, target, approval, decision);
}

/// Answers one approval. `n` means the next match while a search is on, and a denial cannot be
/// taken back, so it denies nothing then.
pub(super) fn answer_approval(
    app: &mut App,
    target: SessionTarget,
    approval: ApprovalId,
    decision: Decision,
) {
    let refused = if decision == Decision::Deny && artifact::searching(app) {
        Some(Refused::SearchActive)
    } else {
        let answered = app.client.answer(target, approval, decision);
        answered.err().map(Refused::Answer)
    };
    if let Some(refused) = refused {
        app.notify(Notice::Refused(refused));
    }
}
