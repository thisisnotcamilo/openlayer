//! A stand-in for `openlayer_client::Client` with the methods the app calls, so `update` runs
//! in unit tests before the core can build a real client. It holds rows the test sets and
//! records every write the app asks for.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Instant, SystemTime};

use openlayer_client::view::{
    Approval, Decision, Health, HealthLine, HomeView, ListRow, Session, Task, TaskView, Turn,
};
use openlayer_client::{
    AnswerRefused, Applied, ApprovalId, AuthState, Delivery, DeviceCode, Focus, QuitRisk,
    SessionId, SessionTarget, SignedOutReason, SubmitRefused, TaskId,
};

/// A write or an auth step the app asked the client for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Call {
    Submit(SessionTarget, String, Delivery),
    Answer(SessionTarget, ApprovalId, Decision),
    ApproveAll(SessionTarget),
    Interrupt(SessionTarget),
    SignIn,
    CancelSignIn,
    SignOut,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Submitted {
    Sending(usize),
    DeniedApproval { approval: ApprovalId },
}

/// A core input: a change to the fake's rows, as a shape or stream delivery would make.
pub struct Input(Box<dyn FnOnce(&mut Client)>);

impl Input {
    pub fn new(change: impl FnOnce(&mut Client) + 'static) -> Self {
        Self(Box::new(change))
    }
}

pub struct Client {
    pub auth: AuthState,
    pub quit_risk: Option<QuitRisk>,
    pub deadline: Option<Instant>,
    pub tasks: Vec<ListRow>,
    pub sessions: HashMap<TaskId, Vec<Session>>,
    /// A session's approvals shape; absent until it has loaded.
    pub approvals: HashMap<SessionId, Vec<Approval>>,
    pub turns: HashMap<SessionId, Vec<Arc<Turn>>>,
    /// Sessions whose shapes are live.
    pub live: HashSet<SessionId>,
    /// The last focus the app stated.
    pub focus: Option<Focus>,
    pub calls: Vec<Call>,
}

impl Client {
    pub fn signed_in() -> Self {
        Self {
            auth: AuthState::SignedIn,
            quit_risk: None,
            deadline: None,
            tasks: Vec::new(),
            sessions: HashMap::new(),
            approvals: HashMap::new(),
            turns: HashMap::new(),
            live: HashSet::new(),
            focus: None,
            calls: Vec::new(),
        }
    }

    pub fn auth(&self) -> &AuthState {
        &self.auth
    }

    pub fn quit_risk(&self) -> Option<QuitRisk> {
        self.quit_risk
    }

    pub fn next_deadline(&self) -> Option<Instant> {
        self.deadline
    }

    pub fn focus(&mut self, focus: Focus) {
        self.focus = Some(focus);
    }

    pub fn apply(&mut self, input: Input, _now: Instant) -> Applied {
        (input.0)(self);
        Applied {
            dirty: true,
            settled: Vec::new(),
        }
    }

    #[expect(clippy::unused_self, reason = "the same signature as Client::tick")]
    pub fn tick(&mut self, _now: Instant) -> Applied {
        Applied::default()
    }

    pub fn home(&self) -> HomeView<'_> {
        HomeView {
            rows: Some(&self.tasks),
            health: live(),
        }
    }

    pub fn task_view(&self, task: &TaskId) -> TaskView<'_> {
        TaskView {
            task: None,
            sessions: self.sessions.get(task).into_iter().flatten().collect(),
            health: live(),
        }
    }

    pub fn session_view<'a>(&'a self, target: &'a SessionTarget) -> SessionView<'a> {
        SessionView {
            client: self,
            session: &target.session,
        }
    }

    pub fn pending_approvals_of(&self, session: &SessionId) -> Option<&[Approval]> {
        self.approvals.get(session).map(Vec::as_slice)
    }

    pub fn task_by_slug(&self, slug: &str) -> Option<&Task> {
        self.tasks
            .iter()
            .map(|row| &row.task)
            .find(|task| task.slug.as_deref() == Some(slug))
    }

    pub fn submit(
        &mut self,
        target: SessionTarget,
        text: String,
        delivery: Delivery,
    ) -> Result<Submitted, SubmitRefused> {
        let empty = text.trim().is_empty();
        let waiting = self.pending(&target.session).first().map(|a| a.id.clone());
        self.calls.push(Call::Submit(target, text, delivery));
        if empty {
            return Err(SubmitRefused::Empty);
        }
        if let Some(approval) = waiting {
            return Ok(Submitted::DeniedApproval { approval });
        }
        let unknown_outcome = self.quit_risk.map_or(0, |risk| risk.unknown_outcome) + 1;
        self.quit_risk = Some(QuitRisk { unknown_outcome });
        Ok(Submitted::Sending(self.calls.len()))
    }

    pub fn answer(
        &mut self,
        target: SessionTarget,
        approval: ApprovalId,
        decision: Decision,
    ) -> Result<(), AnswerRefused> {
        let pending = self
            .pending(&target.session)
            .iter()
            .any(|a| a.id == approval);
        self.calls.push(Call::Answer(target, approval, decision));
        pending.then_some(()).ok_or(AnswerRefused::NotPending)
    }

    pub fn approve_all(&mut self, target: SessionTarget) -> Vec<Result<(), AnswerRefused>> {
        let waiting = self.pending(&target.session).len();
        self.calls.push(Call::ApproveAll(target));
        vec![Ok(()); waiting]
    }

    pub fn interrupt(&mut self, target: SessionTarget) {
        self.calls.push(Call::Interrupt(target));
    }

    pub fn sign_in(&mut self) {
        self.calls.push(Call::SignIn);
        self.auth = AuthState::SigningIn(DeviceCode {
            user_code: "ABCD-EFGH".to_owned(),
            verification_uri: "https://example.test/device".to_owned(),
            expires_at: SystemTime::UNIX_EPOCH,
        });
    }

    pub fn cancel_sign_in(&mut self) {
        self.calls.push(Call::CancelSignIn);
        self.auth = AuthState::SignedOut(SignedOutReason::NoSession);
    }

    pub fn sign_out(&mut self) {
        self.calls.push(Call::SignOut);
        self.auth = AuthState::SignedOut(SignedOutReason::UserSignedOut);
    }

    fn pending(&self, session: &SessionId) -> &[Approval] {
        self.approvals.get(session).map_or(&[], Vec::as_slice)
    }
}

pub struct SessionView<'a> {
    client: &'a Client,
    session: &'a SessionId,
}

impl<'a> SessionView<'a> {
    pub fn health(&self) -> HealthLine {
        if self.client.live.contains(self.session) {
            live()
        } else {
            HealthLine {
                health: Health::Loading { rows: 0 },
                rejected_rows: 0,
            }
        }
    }

    pub fn turns(&self) -> &'a [Arc<Turn>] {
        self.client
            .turns
            .get(self.session)
            .map_or(&[], Vec::as_slice)
    }

    pub fn pending_approvals(&self) -> &'a [Approval] {
        self.client.pending(self.session)
    }
}

fn live() -> HealthLine {
    HealthLine {
        health: Health::Live,
        rejected_rows: 0,
    }
}
