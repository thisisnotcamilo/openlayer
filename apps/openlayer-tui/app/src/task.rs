//! A task's session list (ADR-58).

use openlayer_client::view::{Decision, SessionStatus};
use openlayer_client::{SessionId, SessionTarget, TaskId};

use super::{App, Client, Flow, Notice, Refused, Screen, SessionScreen};
use crate::artifact::{self, ArtifactPane, PaneFocus, Shown};
use crate::keys::{Layer, SessionListAction};

#[derive(Debug)]
pub struct TaskScreen {
    pub task: TaskId,
    /// The session under the cursor, by id, so a reorder keeps it; `None` puts it on the first.
    pub cursor: Option<SessionId>,
    /// The task's artifacts beside the list (S9 section 4). No session: its `S` copies.
    pub artifacts: ArtifactPane,
    pub pane: PaneFocus,
}

impl TaskScreen {
    pub fn new(task: TaskId) -> Self {
        Self {
            task,
            cursor: None,
            artifacts: ArtifactPane::default(),
            pane: PaneFocus::Main,
        }
    }

    pub fn with_cursor_on(task: TaskId, session: SessionId) -> Self {
        Self {
            cursor: Some(session),
            ..Self::new(task)
        }
    }

    pub fn layer(&self) -> Layer {
        match self.pane {
            PaneFocus::Main => Layer::SessionList,
            PaneFocus::Artifact => self.artifacts.layer(),
        }
    }

    /// The session under the cursor, resolved against the current order.
    fn cursor_session(&self, client: &Client) -> Option<SessionId> {
        let view = client.task_view(&self.task);
        match &self.cursor {
            Some(id) if view.sessions.iter().any(|s| &s.id == id) => Some(id.clone()),
            _ => view.sessions.first().map(|s| s.id.clone()),
        }
    }

    /// Feeds `Focus::Task::approvals_of`: the approvals shape of the session under the cursor
    /// is wanted only while that session needs approval.
    pub fn cursor_session_needing_approval(&self, client: &Client) -> Option<SessionId> {
        let session = self.cursor_session(client)?;
        client
            .task_view(&self.task)
            .sessions
            .iter()
            .find(|s| s.id == session && s.status == SessionStatus::NeedsApproval)
            .map(|s| s.id.clone())
    }
}

pub(super) fn list(app: &mut App, action: SessionListAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let Screen::Task(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    match action {
        SessionListAction::Open => {
            if let Some(session) = screen.cursor_session(&app.client) {
                let mut opened = SessionScreen::open(SessionTarget {
                    task: screen.task.clone(),
                    session: session.clone(),
                });
                if let Some(pane) = app.panes.remove(&session) {
                    opened.artifacts = pane;
                }
                app.screen = Screen::Session(opened);
            }
        }
        SessionListAction::Approve | SessionListAction::Deny => {
            let decision = if action == SessionListAction::Approve {
                Decision::Approve
            } else {
                Decision::Deny
            };
            let Some(session) = screen.cursor_session(&app.client) else {
                return Flow::Continue;
            };
            let target = SessionTarget {
                task: screen.task.clone(),
                session: session.clone(),
            };
            // One source: the session's approvals shape, wanted while the cursor is here.
            let approval = app
                .client
                .pending_approvals_of(&session)
                .and_then(|pending| pending.first())
                .map(|a| a.id.clone());
            match approval {
                Some(_) if decision == Decision::Deny && artifact::searching(app) => {
                    app.notify(Notice::Refused(Refused::SearchActive));
                }
                Some(approval) => {
                    if let Err(refused) = app.client.answer(target, approval, decision) {
                        app.notify(Notice::Refused(Refused::Answer(refused)));
                    }
                }
                None => app.notify(Notice::Refused(Refused::OpenTheSession)),
            }
        }
        SessionListAction::GoHome => app.screen = Screen::Home,
        SessionListAction::Move(motion) => {
            let view = app.client.task_view(&screen.task);
            let at = screen
                .cursor
                .as_ref()
                .and_then(|id| view.sessions.iter().position(|s| &s.id == id))
                .unwrap_or(0);
            let to = motion.apply(at, view.sessions.len(), count, page);
            screen.cursor = view.sessions.get(to).map(|s| s.id.clone());
        }
        SessionListAction::ApproveAll => {
            let Some(session) = screen.cursor_session(&app.client) else {
                return Flow::Continue;
            };
            if app
                .client
                .pending_approvals_of(&session)
                .is_none_or(<[_]>::is_empty)
            {
                app.notify(Notice::Refused(Refused::OpenTheSession));
                return Flow::Continue;
            }
            let target = SessionTarget {
                task: screen.task.clone(),
                session,
            };
            super::session::approve_all(app, target);
        }
        SessionListAction::Pane => {
            if matches!(screen.artifacts.shown, Shown::Hidden) {
                screen.artifacts.shown = Shown::List { cursor: None };
            }
            screen.pane = PaneFocus::Artifact;
        }
        SessionListAction::Artifacts => crate::artifact::show_list(app),
        SessionListAction::Help => {
            app.overlay = Some(super::Overlay::help(crate::keys::Layer::SessionList));
        }
    }
    Flow::Continue
}
