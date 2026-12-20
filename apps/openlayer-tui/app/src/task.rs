use openlayer_client::view::{Decision, Session, SessionStatus, TaskView};
use openlayer_client::{SessionId, SessionTarget, TaskId};

use super::{App, Client, Flow, Notice, Refused, Screen, SessionScreen, session::remember_screen};
use crate::artifact::{ArtifactPane, PaneFocus};
use crate::keys::{Layer, SessionListAction};
use crate::matches::step_rows;

#[derive(Debug)]
pub struct TaskScreen {
    pub task: TaskId,
    pub cursor: Option<SessionId>,
    pub artifacts: ArtifactPane,
    pub pane: PaneFocus,
    pub search: Option<String>,
}

impl TaskScreen {
    pub fn new(task: TaskId) -> Self {
        Self {
            task,
            cursor: None,
            artifacts: ArtifactPane::default(),
            pane: PaneFocus::Main,
            search: None,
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

    fn cursor_session(&self, client: &Client) -> Option<SessionId> {
        let view = client.task_view(&self.task);
        self.cursor_in(&view).map(|session| session.id.clone())
    }

    pub fn cursor_in<'a>(&self, view: &'a TaskView<'_>) -> Option<&'a Session> {
        let at_cursor = view
            .sessions
            .iter()
            .find(|session| Some(&session.id) == self.cursor.as_ref());
        at_cursor
            .or(view.sessions.first())
            .map(|session| &**session)
    }

    pub fn cursor_session_needing_approval(&self, client: &Client) -> Option<SessionId> {
        let view = client.task_view(&self.task);
        self.cursor_in(&view)
            .filter(|session| session.status == SessionStatus::NeedsApproval)
            .map(|session| session.id.clone())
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
                if let Some(draft) = app.drafts.remove(&session) {
                    opened.composer = draft;
                }
                opened.list_search = screen.search.take();
                remember_screen(app);
                app.screen = Screen::Session(opened);
            }
        }
        SessionListAction::DenyOrNextMatch if screen.search.is_some() => {
            go_to_match(app, true, count);
        }
        SessionListAction::PreviousMatch => go_to_match(app, false, count),
        SessionListAction::Approve | SessionListAction::DenyOrNextMatch => {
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
            let approval = app
                .client
                .pending_approvals_of(&session)
                .and_then(|pending| pending.first())
                .map(|a| a.id.clone());
            if let Some(approval) = approval {
                super::session::answer_approval(app, target, approval, decision);
            } else {
                let refused = no_approval(screen, &app.client);
                app.notify(Notice::Refused(refused));
            }
        }
        SessionListAction::GoHome => {
            remember_screen(app);
            app.screen = Screen::Home;
        }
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
                let refused = no_approval(screen, &app.client);
                app.notify(Notice::Refused(refused));
                return Flow::Continue;
            }
            let target = SessionTarget {
                task: screen.task.clone(),
                session,
            };
            super::session::approve_all(app, target);
        }
        SessionListAction::Pane => crate::artifact::enter(app),
        SessionListAction::FullScreen => crate::artifact::full_screen(app),
        SessionListAction::Artifacts => crate::artifact::show_list(app),
        SessionListAction::Search => crate::artifact::open_search(app),
        SessionListAction::Help => {
            app.overlay = Some(super::Overlay::help(crate::keys::Layer::SessionList));
        }
    }
    Flow::Continue
}

fn no_approval(screen: &TaskScreen, client: &Client) -> Refused {
    let loading = screen
        .cursor_session_needing_approval(client)
        .is_some_and(|session| client.pending_approvals_of(&session).is_none());
    if loading {
        Refused::ApprovalsLoading
    } else {
        Refused::NothingWaits
    }
}

pub(super) fn run_search(app: &mut App, query: String) {
    if let Screen::Task(screen) = &mut app.screen {
        screen.search = Some(query);
    }
    go_to_match(app, true, None);
}

fn go_to_match(app: &mut App, forward: bool, count: Option<u32>) {
    let Screen::Task(screen) = &mut app.screen else {
        return;
    };
    let Some(query) = &screen.search else {
        app.notify(Notice::Refused(Refused::NoSearch));
        return;
    };
    let cursor = screen.cursor_session(&app.client);
    let view = app.client.task_view(&screen.task);
    let at = view
        .sessions
        .iter()
        .position(|session| Some(&session.id) == cursor.as_ref())
        .unwrap_or(0);
    // As the list shows them, with a space for each line break.
    let titles: Vec<String> = view
        .sessions
        .iter()
        .map(|session| session.display_title().unwrap_or_default())
        .map(|title| title.replace(char::is_control, " "))
        .collect();
    let titles = titles.iter().map(String::as_str);
    if let Some((to, wrapped)) = step_rows(titles, query, at, forward, count) {
        screen.cursor = view.sessions.get(to).map(|session| session.id.clone());
        if wrapped {
            app.notify(Notice::SearchWrapped { forward });
        }
    } else {
        let refused = Refused::NoMatch(query.clone());
        app.notify(Notice::Refused(refused));
    }
}
