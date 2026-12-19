//! The session screen: the transcript in normal mode and the composer in insert mode.

use std::borrow::Cow;
use std::collections::BTreeSet;
use std::sync::Arc;

use openlayer_client::view::{
    Artifact, ArtifactId, Decision, ItemKey, PermissionsMode, QueuedMessage, Session,
    SessionStatus, SessionView, ToolCall, ToolOutcome, TranscriptItem, Turn,
};
use openlayer_client::{ApprovalId, Delivery, SessionPatch, SessionTarget};

use super::{
    App, Client, Flow, Interrupting, Notice, Overlay, Refused, Screen, Submitted, TaskScreen,
};
use crate::artifact::{self, ArtifactPane, PaneFocus};
use crate::editor::Editor;
use crate::keys::{ComposerAction, ConfirmInterruptAction, Layer, Motion, TranscriptAction};
use crate::message_box;
use crate::transcript_search::{Nothing, TranscriptSearch};

/// Normal or insert, the only two modes of this screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionMode {
    Normal,
    Insert,
}

/// Where the transcript cursor is. `Entering` until the session's shapes have loaded, then
/// the oldest pending approval or the tail (entry-target-pending-approval).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TranscriptCursor {
    Entering,
    /// On the last row; follows new items.
    Tail,
    /// On one item by its stable key, so it stays put when rows load above it.
    At(ItemKey),
    /// On a pending queued message, by its id, in the queue below the transcript. A message
    /// that left the queue reads as the tail.
    Queued(String),
}

/// The composer's draft. Owned by the screen of the session it is for, so a draft can never
/// be sent to another session.
#[derive(Debug, Default)]
pub struct Composer {
    /// Boxed with its like below, so a screen stays small to move.
    editor: Box<Editor>,
    /// While a queued message is edited here: its id, and the draft put aside meanwhile.
    editing: Option<(String, Box<Editor>)>,
    /// The slash command chosen in the menu, an index into what the typed `/` word matches;
    /// back to the first whenever the text changes.
    command: usize,
}

impl Composer {
    pub fn editor(&self) -> &Editor {
        &self.editor
    }

    pub(crate) fn editor_mut(&mut self) -> &mut Editor {
        &mut self.editor
    }

    /// The slash command chosen in the menu.
    pub fn command(&self) -> usize {
        self.command
    }

    /// The text up to the cursor, whose last word may be a slash command being typed.
    pub fn typed(&self) -> &str {
        &self.editor.text()[..self.editor.cursor()]
    }

    /// Completes the `/` word before the cursor with `inserted`, then a space, as picking a
    /// command in the web's menu does.
    fn complete(&mut self, inserted: &str) {
        let Some((query, _)) = openlayer_client::view::typed_slash_query(self.typed()) else {
            return;
        };
        let start = self.editor.cursor() - query.len() - 1;
        self.editor
            .replace_before_cursor(start, &format!("{inserted} "));
        self.command = 0;
    }

    /// The queued message being edited, if any.
    pub fn editing(&self) -> Option<&str> {
        self.editing.as_ref().map(|(queued, _)| queued.as_str())
    }

    /// Puts the draft aside and holds `text`, the queued message's, for editing.
    fn start_edit(&mut self, queued: String, text: &str) {
        self.cancel_edit();
        let draft = std::mem::replace(&mut self.editor, Box::new(Editor::with_text(text)));
        self.editing = Some((queued, draft));
    }

    /// Ends an edit: the edited text goes, the draft comes back.
    pub(super) fn cancel_edit(&mut self) {
        if let Some((_, draft)) = self.editing.take() {
            self.editor = draft;
        }
    }

    /// Moves the draft out for a submit; the composer is empty after.
    pub fn take(&mut self) -> String {
        std::mem::take(&mut self.editor).text().to_owned()
    }

    /// A refused send's text comes back only into an empty composer (continue-v2-optimistic),
    /// so a new draft typed meanwhile is never overwritten.
    pub fn restore_if_empty(&mut self, text: &str) {
        if self.editor.is_empty() {
            *self.editor = Editor::with_text(text);
        }
    }

    pub fn text(&self) -> &str {
        self.editor.text()
    }
}

#[derive(Debug)]
pub struct SessionScreen {
    /// The only session identity in the app. The artifact pane's feedback goes here.
    pub target: SessionTarget,
    pub mode: SessionMode,
    pub cursor: TranscriptCursor,
    pub composer: Composer,
    /// Tool calls and thinking blocks shown expanded, by their stable key.
    pub expanded: BTreeSet<ItemKey>,
    /// The task's artifacts beside the transcript (slice B). Remembered per session for the
    /// run (S9 S1); a new screen starts hidden.
    pub artifacts: ArtifactPane,
    pub pane: PaneFocus,
    /// What `/` found, until `Esc`.
    pub search: Option<Box<TranscriptSearch>>,
    /// What the session list was searched for when this opened, for the way back.
    pub(super) list_search: Option<String>,
    /// Where the reader scrolled the cursor's item to. Otherwise the view places it.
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

    /// `y` and `n`: the tool call under the cursor when it waits for approval, else the
    /// oldest pending approval of this session. Both read the same approvals shape.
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

    /// The key of the item under the cursor; the tail is the last item.
    fn cursor_key<'a>(&'a self, turns: &'a [Arc<Turn>]) -> Option<&'a ItemKey> {
        match &self.cursor {
            TranscriptCursor::At(key) => Some(key),
            TranscriptCursor::Tail => turns.iter().rev().find_map(|turn| turn.keys.last()),
            TranscriptCursor::Entering | TranscriptCursor::Queued(_) => None,
        }
    }

    /// The queued message under the cursor, while it is still in the queue.
    fn queued_target(&self, client: &Client) -> Option<String> {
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

/// Where the tool call that waits on `approval` sits, for the entry cursor.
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

/// The rows `j` and `k` stop on, in order, which the line numbers count: the compacted turns
/// as the one row that stands for them, each item of the open turns, the text still streaming
/// and the sends not yet confirmed as one, then each queued message.
pub struct Stops<'a> {
    turns: &'a [Arc<Turn>],
    /// Turns before this one are compacted (they are always a prefix).
    pub first_open: usize,
    live: bool,
    /// The pending queued messages, oldest first.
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

    /// The stop of item `item` of open turn `turn`.
    pub fn item(&self, turn: usize, item: usize) -> usize {
        let before = self.turns.get(self.first_open..turn).unwrap_or_default();
        usize::from(self.first_open > 0)
            + before.iter().map(|turn| turn.items.len()).sum::<usize>()
            + item
    }

    /// The stop after the last item, where the live text and the unconfirmed sends are.
    pub fn live(&self) -> usize {
        self.item(self.turns.len(), 0)
    }

    /// The stop of queued message `index`.
    pub fn queued(&self, index: usize) -> usize {
        self.transcript() + index
    }

    /// Stops above the queue.
    fn transcript(&self) -> usize {
        self.live() + usize::from(self.live)
    }

    /// The stop `cursor` is on. A key that left the transcript stands at the next item after it,
    /// and a message that left the queue at the tail.
    pub fn index(&self, cursor: &TranscriptCursor) -> usize {
        let tail = self.tail();
        match cursor {
            TranscriptCursor::At(key) => self
                .turns
                .iter()
                .enumerate()
                .find_map(|(turn, of)| Some((turn, of.keys.iter().position(|k| k >= key)?)))
                .map_or(tail, |(turn, item)| {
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

    /// The last stop above the queue, which follows new items.
    fn tail(&self) -> usize {
        self.transcript().saturating_sub(1)
    }

    /// The first stop, at its top.
    fn first(&self) -> TranscriptCursor {
        self.item_at_stop(0)
            .map_or_else(|| self.cursor(0), |key| TranscriptCursor::At(key.clone()))
    }

    /// The item at stop `index`; `None` for the live text and a queued message.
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

    /// The cursor on stop `index`. The last one above the queue is the tail, which follows new
    /// items.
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

/// Where an item starts on the screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    /// Negative above the screen.
    row: isize,
    /// The rows it had, at the width it had them.
    rows: usize,
    width: usize,
}

impl Place {
    /// The row to start it on now that it has `rows` at `width`. At another width, as after `f`,
    /// the same part of its text is at the top of the screen.
    pub fn row_at(self, rows: usize, width: usize) -> isize {
        let signed = |rows: usize| isize::try_from(rows).unwrap_or(isize::MAX);
        if self.row >= 0 || self.width == width || self.rows == 0 {
            return self.row;
        }
        self.row.saturating_mul(signed(rows)) / signed(self.rows)
    }
}

/// What a frame showed of the transcript. Only the view wraps items, so `ctrl-f` and its kin move
/// by the rows it reports here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranscriptFrame {
    /// The columns the items were wrapped to.
    pub width: usize,
    pub height: usize,
    /// Each stop on screen: its first row, negative when that is above the screen, and how many
    /// rows it has.
    pub stops: Vec<(usize, isize, usize)>,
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
    let signed = |rows: usize| isize::try_from(rows).unwrap_or(isize::MAX);
    let height = signed(frame.height);
    let rows = match motion {
        Motion::HalfDown | Motion::HalfUp => height / 2,
        _ => height - signed(PAGE_OVERLAP),
    }
    .max(1);
    let (stop, row) = if matches!(motion, Motion::HalfDown | Motion::PageDown) {
        let tail = stops.tail();
        if at > tail {
            // On a queued message, which is below the transcript already.
            return;
        }
        let at_end =
            |&(stop, row, len): &(usize, isize, usize)| stop == tail && row + signed(len) <= height;
        if frame.stops.last().is_none_or(at_end) {
            screen.go(stops.cursor(tail));
            return;
        }
        // The item the new screen starts in, unless only the blank row after it is left.
        let shows = |&&(_, row, len): &&(usize, isize, usize)| row + signed(len) > rows + 1;
        let first = frame.stops.iter().find(shows).or(frame.stops.last());
        first.map_or((at, 0), |&(stop, row, _)| (stop, row - rows))
    } else {
        match frame.stops.first() {
            Some(&(stop, row, _)) if stop > 0 || row < 0 => (stop, row + rows),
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
    let rows = frame.stops.iter().find(|(shown, ..)| *shown == stop);
    screen.place = Some(Place {
        row,
        rows: rows.map_or(0, |(_, _, rows)| *rows),
        width: frame.width,
    });
}

/// `Enter` after `/` on the transcript.
pub(super) fn run_search(app: &mut App, query: String) {
    // From the key help of the composer, whose keys go to the match.
    leave_composer(app);
    if let Screen::Session(screen) = &mut app.screen {
        screen.search = Some(Box::new(TranscriptSearch::new(query)));
    }
    go_to_match(app, true, None);
}

/// `n` and `N` in the transcript. A collapsed item opens to show its match.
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

/// Normal mode.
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
            screen.composer.editor.start_insert();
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
            None => {
                submit(app, Delivery::Send);
            }
        },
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
        TranscriptAction::Deny if screen.search.is_some() => go_to_match(app, true, count),
        TranscriptAction::PreviousMatch => go_to_match(app, false, count),
        TranscriptAction::Deny => answer(app, Decision::Deny),
        TranscriptAction::ApproveAll => {
            let target = screen.target.clone();
            approve_all(app, target);
        }
        TranscriptAction::Back => {
            let task = screen.target.task.clone();
            let session = screen.target.session.clone();
            let search = screen.list_search.take();
            remember_screen(app);
            let mut list = TaskScreen::with_cursor_on(task, session);
            list.search = search;
            app.screen = Screen::Task(list);
        }
        TranscriptAction::GoHome => {
            remember_screen(app);
            app.screen = Screen::Home;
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

/// `e`: the queued message under the cursor into the composer, the draft put aside.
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

/// `A`, as the web's toggle: any mode but auto-accept edits reads as off
/// (handleAutoAcceptToggle).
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

/// Changes the open session's fields in the patch `change` builds from its row, as the web's
/// session actions do one field at a time (`session-mutations-optimistic`).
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

/// `:bypass`: off when it is on, else on. Typing the command is the web's confirmation.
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

/// `:archive` and `:unarchive`.
pub(super) fn set_archived(app: &mut App, archived: bool) {
    update_session(app, |_| {
        Some(SessionPatch {
            archived: Some(archived),
            ..SessionPatch::default()
        })
    });
}

/// `:rename <title>`.
pub(super) fn rename(app: &mut App, title: &str) {
    if title.is_empty() {
        app.notify(Notice::Refused(Refused::NoTitle));
        return;
    }
    update_session(app, |_| {
        Some(SessionPatch {
            title: Some(title.to_owned()),
            ..SessionPatch::default()
        })
    });
}

/// Keeps the artifact pane and the draft of the session being left, so opening the session again
/// in this run shows the same artifact where the reader was (ADR 0019), and loses no text.
fn remember_screen(app: &mut App) {
    if let Screen::Session(screen) = &mut app.screen {
        let session = &screen.target.session;
        let pane = std::mem::take(&mut screen.artifacts);
        app.panes.insert(session.clone(), pane);
        let draft = std::mem::take(&mut screen.composer);
        if !draft.editor.is_empty() {
            app.drafts.insert(session.clone(), draft);
        }
    }
}

/// `ga`: opens the artifact the tool card under the cursor wrote, matched exactly by its path
/// against the task's artifacts (ADR 0019).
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

/// The one live artifact of the task whose path the call wrote or edited:
/// `.openlayer/tasks/<slug>/<file name>`, relative or under any directory.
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

/// `I`, as useSessionSendControls does it: only while the agent works, as the web offers it
/// only then (ContinueSessionInput `canInterruptAndSend`); a draft that would interrupt
/// running subagents asks first; an empty draft falls through to the submit's own refusal.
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

/// The interrupt question. Yes sends what it held: the draft as it is now, or the queued message.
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

/// `S` on a queued message. While subagents run it asks first, as the web's send-now does
/// (useSessionSendControls `queued_send_now`), because delivering it interrupts the turn.
fn send_queued_now(app: &mut App, queued: String) {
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

fn deliver_queued_now(app: &mut App, queued: &str) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let target = screen.target.clone();
    screen.go(past_queued(&app.client, &target, queued));
    if let Err(refused) = app.client.send_queued_now(target, queued) {
        app.notify(Notice::Refused(Refused::Queued(refused)));
    }
}

/// Where the cursor goes when `queued` leaves the queue: the next message, else the one
/// before, else the tail.
fn past_queued(client: &Client, target: &SessionTarget, queued: &str) -> TranscriptCursor {
    let view = client.session_view(target);
    let messages = view.queued();
    let Some(index) = messages.iter().position(|message| message.id == queued) else {
        return TranscriptCursor::Tail;
    };
    messages
        .get(index + 1)
        .or_else(|| index.checked_sub(1).and_then(|before| messages.get(before)))
        .map_or(TranscriptCursor::Tail, |message| {
            TranscriptCursor::Queued(message.id.clone())
        })
}

/// Insert mode. `ctrl-n`, `ctrl-p`, and `ctrl-y` are the slash menu's; the rest is the box's.
pub(super) fn composer(app: &mut App, action: ComposerAction) -> Flow {
    let Screen::Session(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    let commands = || {
        app.client
            .session_view(&screen.target)
            .slash_commands(screen.composer.typed())
    };
    match action {
        ComposerAction::Edit(action) => {
            screen.composer.command = 0;
            return message_box::insert(app, action);
        }
        ComposerAction::NextCommand | ComposerAction::PreviousCommand => {
            let last = commands().len().saturating_sub(1);
            let composer = &mut screen.composer;
            composer.command = match action {
                ComposerAction::NextCommand if composer.command >= last => 0,
                ComposerAction::NextCommand => composer.command + 1,
                _ if composer.command == 0 => last,
                _ => composer.command - 1,
            };
        }
        ComposerAction::PickCommand => {
            if let Some(command) = commands().get(screen.composer.command) {
                screen.composer.complete(command.inserted());
            }
        }
    }
    Flow::Continue
}

/// `Enter` in the composer. The box keeps the keys until a message goes: what is typed next would
/// otherwise run as the transcript's keys.
pub(super) fn submit_composer(app: &mut App) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    if screen.composer.editing.is_some() {
        save_edit(app);
    } else if screen.composer.text().trim().is_empty() {
        let refused = Refused::Submit(openlayer_client::SubmitRefused::Empty);
        app.notify(Notice::Refused(refused));
    } else if submit(app, Delivery::Send)
        && let Screen::Session(screen) = &mut app.screen
    {
        screen.mode = SessionMode::Normal;
    }
}

/// `q` in the composer. Leaving an edit drops it and brings the draft back; a draft is kept.
pub(super) fn leave_composer(app: &mut App) {
    if let Screen::Session(screen) = &mut app.screen {
        screen.mode = SessionMode::Normal;
        screen.composer.cancel_edit();
    }
}

/// `Enter` while editing a queued message: the edit goes to the client, which shows it in the
/// queue at once, and the draft comes back. An empty edit stays open.
fn save_edit(app: &mut App) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let Some((queued, _)) = &screen.composer.editing else {
        return;
    };
    let edited = app.client.edit_queued(
        screen.target.clone(),
        queued,
        screen.composer.text().to_owned(),
    );
    if edited != Err(openlayer_client::QueuedRefused::Empty) {
        screen.composer.cancel_edit();
        screen.mode = SessionMode::Normal;
    }
    if let Err(refused) = edited {
        app.notify(Notice::Refused(Refused::Queued(refused)));
    }
}

/// Whether the client took the draft. The send path: the draft moves into the client, which decides send, queue, or deny-with-
/// feedback, mints the one id, and shows the write as a pending row until its row syncs.
fn submit(app: &mut App, delivery: Delivery) -> bool {
    let Screen::Session(screen) = &mut app.screen else {
        return false;
    };
    let text = screen.composer.take();
    match app.client.submit(screen.target.clone(), text, delivery) {
        Ok(Submitted::Sending(_)) => screen.go(TranscriptCursor::Tail),
        Ok(Submitted::DeniedApproval { .. }) => {}
        Err(refused) => {
            if let openlayer_client::SubmitRefused::CannotDeliver { text }
            | openlayer_client::SubmitRefused::NoPromptAccess { text }
            | openlayer_client::SubmitRefused::NotLoaded { text }
            | openlayer_client::SubmitRefused::HostOffline { text } = &refused
            {
                screen.composer.restore_if_empty(text);
            }
            app.notify(Notice::Refused(Refused::Submit(refused)));
            return false;
        }
    }
    true
}

/// `Y`: answers every approval waiting now. The bottom line has room for one notice, so it
/// names the first refusal.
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
