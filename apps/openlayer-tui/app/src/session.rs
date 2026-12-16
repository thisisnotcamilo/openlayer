//! The session screen: the transcript in normal mode and the composer in insert mode.

use std::collections::BTreeSet;
use std::sync::Arc;

use openlayer_client::view::{Decision, ItemKey, ToolOutcome, TranscriptItem, Turn};
use openlayer_client::{ApprovalId, Delivery, SessionTarget};

use super::{App, Client, Flow, Notice, Overlay, Refused, Screen, Submitted, TaskScreen};
use crate::keys::{ComposerAction, ConfirmInterruptAction, Layer, Motion, TranscriptAction};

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
}

/// The composer's draft. Owned by the screen of the session it is for, so a draft can never
/// be sent to another session.
#[derive(Debug, Default)]
pub struct Composer {
    text: String,
}

impl Composer {
    /// Moves the draft out for a submit; the composer is empty after.
    pub fn take(&mut self) -> String {
        std::mem::take(&mut self.text)
    }

    /// A refused send's text comes back only into an empty composer (continue-v2-optimistic),
    /// so a new draft typed meanwhile is never overwritten.
    pub fn restore_if_empty(&mut self, text: &str) {
        if self.text.is_empty() {
            text.clone_into(&mut self.text);
        }
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    /// A bracketed paste: text with its line breaks, never keys. Other control characters
    /// (a pasted escape sequence) are dropped.
    pub(super) fn paste(&mut self, text: &str) {
        let text = text.replace("\r\n", "\n").replace('\r', "\n");
        self.text.extend(
            text.chars()
                .filter(|&c| c == '\n' || c == '\t' || !c.is_control()),
        );
    }
}

#[derive(Debug)]
pub struct SessionScreen {
    /// The only session identity in the app.
    pub target: SessionTarget,
    pub mode: SessionMode,
    pub cursor: TranscriptCursor,
    pub composer: Composer,
    /// Tool calls and thinking blocks shown expanded, by their stable key.
    pub expanded: BTreeSet<ItemKey>,
}

impl SessionScreen {
    pub fn open(target: SessionTarget) -> Self {
        Self {
            target,
            mode: SessionMode::Normal,
            cursor: TranscriptCursor::Entering,
            composer: Composer::default(),
            expanded: BTreeSet::new(),
        }
    }

    pub fn layer(&self) -> Layer {
        match self.mode {
            SessionMode::Normal => Layer::Transcript,
            SessionMode::Insert => Layer::Composer,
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
            TranscriptCursor::Entering => None,
        }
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

/// The cursor after `count` motions over the items in order. The last item is the tail, which
/// follows new items; a key that left the transcript stands at the next item after it.
fn moved(
    cursor: &TranscriptCursor,
    turns: &[Arc<Turn>],
    motion: Motion,
    count: u32,
    page: usize,
) -> TranscriptCursor {
    let keys: Vec<&ItemKey> = turns.iter().flat_map(|turn| &turn.keys).collect();
    let Some(last) = keys.len().checked_sub(1) else {
        return TranscriptCursor::Tail;
    };
    let at = match cursor {
        TranscriptCursor::At(key) => keys.iter().position(|k| *k >= key).unwrap_or(last),
        TranscriptCursor::Entering | TranscriptCursor::Tail => last,
    };
    match motion.apply(at, keys.len(), count, page) {
        to if to == last => TranscriptCursor::Tail,
        to => TranscriptCursor::At(keys[to].clone()),
    }
}

/// Normal mode.
pub(super) fn transcript(app: &mut App, action: TranscriptAction, count: u32) -> Flow {
    let page = app.page();
    let Screen::Session(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    match action {
        TranscriptAction::Move(motion) => {
            let turns = app.client.session_view(&screen.target).turns();
            screen.cursor = moved(&screen.cursor, turns, motion, count, page);
        }
        TranscriptAction::Insert => screen.mode = SessionMode::Insert,
        TranscriptAction::Toggle => {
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
        TranscriptAction::Send => submit(app, Delivery::Send),
        TranscriptAction::Queue => submit(app, Delivery::Queue),
        TranscriptAction::Interrupt => {
            let target = screen.target.clone();
            app.client.interrupt(target);
        }
        TranscriptAction::InterruptAndSend => {
            // useSessionSendControls: a draft that would interrupt running subagents asks
            // first; an empty draft falls through to the submit's own refusal.
            let subagents = app.client.session_view(&screen.target).running_subagents();
            if subagents > 0 && !screen.composer.text().trim().is_empty() {
                app.overlay = Some(Overlay::ConfirmInterrupt { subagents });
            } else {
                submit(app, Delivery::InterruptAndSend);
            }
        }
        TranscriptAction::Approve => answer(app, Decision::Approve),
        TranscriptAction::Deny => answer(app, Decision::Deny),
        TranscriptAction::ApproveAll => {
            let target = screen.target.clone();
            approve_all(app, target);
        }
        TranscriptAction::Back => {
            let task = screen.target.task.clone();
            let session = screen.target.session.clone();
            app.screen = Screen::Task(TaskScreen::with_cursor_on(task, session));
        }
        TranscriptAction::GoHome => app.screen = Screen::Home,
        TranscriptAction::Help => {
            app.overlay = Some(Overlay::Help {
                layer: Layer::Transcript,
                scroll: 0,
            });
        }
    }
    Flow::Continue
}

/// The interrupt question. Yes sends the composer's draft as it is now.
pub(super) fn confirm_interrupt(app: &mut App, action: ConfirmInterruptAction) -> Flow {
    app.overlay = None;
    match action {
        ConfirmInterruptAction::Interrupt => submit(app, Delivery::InterruptAndSend),
        ConfirmInterruptAction::Cancel => {}
    }
    Flow::Continue
}

/// Insert mode.
pub(super) fn composer(app: &mut App, action: ComposerAction) -> Flow {
    let Screen::Session(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    match action {
        ComposerAction::Type(c) => screen.composer.text.push(c),
        ComposerAction::Newline => screen.composer.text.push('\n'),
        ComposerAction::Backspace => {
            screen.composer.text.pop();
        }
        ComposerAction::KillLine => {
            let start = screen.composer.text.rfind('\n').map_or(0, |i| i + 1);
            screen.composer.text.truncate(start);
        }
        ComposerAction::Submit => {
            screen.mode = SessionMode::Normal;
            submit(app, Delivery::Send);
        }
    }
    Flow::Continue
}

/// The send path: the draft moves into the client, which decides send, queue, or deny-with-
/// feedback, mints the one id, and shows the write as a pending row until its row syncs.
fn submit(app: &mut App, delivery: Delivery) {
    let Screen::Session(screen) = &mut app.screen else {
        return;
    };
    let text = screen.composer.take();
    match app.client.submit(screen.target.clone(), text, delivery) {
        Ok(Submitted::Sending(_)) => screen.cursor = TranscriptCursor::Tail,
        Ok(Submitted::DeniedApproval { .. }) => {}
        Err(refused) => {
            if let openlayer_client::SubmitRefused::CannotDeliver { text }
            | openlayer_client::SubmitRefused::NoPromptAccess { text }
            | openlayer_client::SubmitRefused::NotLoaded { text }
            | openlayer_client::SubmitRefused::HostOffline { text } = &refused
            {
                screen.composer.restore_if_empty(text);
            }
            app.notice = Some(Notice::Refused(Refused::Submit(refused)));
        }
    }
}

/// `Y`: answers every approval waiting now. The bottom line has room for one notice, so it
/// names the first refusal.
pub(super) fn approve_all(app: &mut App, target: SessionTarget) {
    let results = app.client.approve_all(target);
    if results.is_empty() {
        app.notice = Some(Notice::Refused(Refused::NothingWaits));
    } else if let Some(refused) = results.into_iter().find_map(Result::err) {
        app.notice = Some(Notice::Refused(Refused::Answer(refused)));
    }
}

fn answer(app: &mut App, decision: Decision) {
    let Screen::Session(screen) = &app.screen else {
        return;
    };
    let Some(approval) = screen.approval_target(&app.client) else {
        app.notice = Some(Notice::Refused(Refused::NothingWaits));
        return;
    };
    let target = screen.target.clone();
    if let Err(refused) = app.client.answer(target, approval, decision) {
        app.notice = Some(Notice::Refused(Refused::Answer(refused)));
    }
}
