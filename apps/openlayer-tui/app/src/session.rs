//! The session screen: the transcript in normal mode and the composer in insert mode.

use openlayer_client::view::{Decision, ItemKey, ToolOutcome, TranscriptItem};
use openlayer_client::{ApprovalId, Client, Delivery, SessionTarget, Submitted};

use super::{App, Flow, Notice, Overlay, Refused, Screen, TaskScreen};
use crate::keys::{ComposerAction, Layer, TranscriptAction};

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
}

#[derive(Debug)]
pub struct SessionScreen {
    /// The only session identity in the app.
    pub target: SessionTarget,
    pub mode: SessionMode,
    pub cursor: TranscriptCursor,
    pub composer: Composer,
}

impl SessionScreen {
    pub fn open(target: SessionTarget) -> Self {
        Self {
            target,
            mode: SessionMode::Normal,
            cursor: TranscriptCursor::Entering,
            composer: Composer::default(),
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
            && let Some(TranscriptItem::Tool(call)) = view.turns().iter().find_map(|turn| {
                let index = turn.keys.iter().position(|k| k == key)?;
                turn.items.get(index)
            })
            && let ToolOutcome::NeedsApproval { approval, .. } = &call.outcome
        {
            return Some(approval.clone());
        }
        view.pending_approvals().first().map(|a| a.id.clone())
    }
}

/// Normal mode.
pub(super) fn transcript(app: &mut App, action: TranscriptAction, count: u32) -> Flow {
    let Screen::Session(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    match action {
        TranscriptAction::Move(motion) => {
            // TODO: move over the turns' item keys and the live tail by `count`; Bottom sets
            // Tail.
            let _ = (motion, count);
            todo!()
        }
        TranscriptAction::Insert => screen.mode = SessionMode::Insert,
        TranscriptAction::Toggle => {
            // TODO: expand or collapse the item under the cursor (view state keyed by ItemKey).
            todo!()
        }
        TranscriptAction::Send => submit(app, Delivery::Send),
        TranscriptAction::Queue => submit(app, Delivery::Queue),
        TranscriptAction::Interrupt => {
            let target = screen.target.clone();
            app.client.interrupt(target);
        }
        TranscriptAction::Approve => answer(app, Decision::Approve),
        TranscriptAction::Deny => answer(app, Decision::Deny),
        TranscriptAction::ApproveAll => {
            // TODO: a notice per refusal.
            let target = screen.target.clone();
            let _ = app.client.approve_all(target);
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
            | openlayer_client::SubmitRefused::NotLoaded { text } = &refused
            {
                screen.composer.restore_if_empty(text);
            }
            app.notice = Some(Notice::Refused(Refused::Submit(refused)));
        }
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
