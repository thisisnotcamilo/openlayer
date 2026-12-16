//! `Client`: the deterministic heart of the core.
//!
//! It owns the store, the write ledger, the auth state, and the set of readers that should
//! run. Every method is synchronous and does no I/O. Methods that need I/O queue a [`Cmd`] in
//! an outbox that the shell's loop drains into the [`crate::Driver`], so an update cannot
//! "forget" to run an effect, and the core is tested without a runtime.
//!
//! What runs is derived, never commanded: the shell states its [`Focus`] after every update,
//! and `reconcile` diffs the wanted readers against the running ones. Leaving a session stops
//! its four shapes and its live reader by name, with nothing kept alive by a clone held
//! elsewhere. The client only dispatches: each journey (`home`, `sessions`, `auth`) decides
//! what its focus wants, owns its tables, and builds its writes.

use std::collections::{BTreeMap, HashMap};
use std::time::Instant;

use crate::auth::{Auth, AuthEffect, AuthInput, AuthState, Epoch, SavedSession};
use crate::board::TaskScope;
use crate::domain::{ApprovalId, Decision, SessionId, TaskId};
use crate::env::Environment;
use crate::error::{ApiError, SessionFileError};
use crate::sessions::live::{LiveStatus, StreamValue};
use crate::store::Store;
use crate::sync::{Delta, Route, SyncState};
use crate::writes::{
    AnswerRefused, Delivery, Ledger, Post, Posted, QuitRisk, ResendRefused, SessionTarget, Settled,
    SubmitRefused, Submitted, WriteId,
};

/// What the user is looking at. The shell derives it from its screen after every update
/// (`focus_of` in the app crate); the screen is the only place a session identity lives.
///
/// Closed: each variant belongs to one journey, which decides what it wants. A new journey
/// adds a variant, and the exhaustive match in `Client::wanted` shows where it plugs in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Focus {
    /// Home's list, with whose tasks it shows. The home journey.
    Home(TaskScope),
    /// A task's session list. `approvals_of` is the session under the cursor when it needs
    /// approval, so `y`, `n`, and `Y` there answer from that session's approvals shape
    /// (ADR-59). Declared here, not subscribed by a side effect of moving the cursor. The
    /// home journey.
    Task {
        task: TaskId,
        approvals_of: Option<SessionId>,
    },
    /// One open session. The task is required: a session's writes never infer it. The
    /// sessions journey.
    Session(SessionTarget),
}

/// One follower generation. Every input carries the generation that produced it; the client
/// drops inputs from a generation it no longer runs, so a stopped reader's last message
/// cannot land in a newer table.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct SubId(pub(crate) u64);

/// A long-running reader the client may want.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) enum Want {
    Shape(Route),
    Live(SessionId),
}

/// An effect for the driver. Opaque to the shell: it can only pass it on. No `Debug`, since
/// an auth effect carries the credential.
pub struct Cmd(pub(crate) CmdKind);

#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum CmdKind {
    Start { sub: SubId, want: Want },
    Stop { sub: SubId },
    Post(Post),
    Auth(AuthEffect),
}

/// Something the driver learned. Opaque to the shell: it can only pass it to `Client::apply`.
/// No `Debug`, since a sign-in input carries the new session.
pub struct Input(pub(crate) InputKind);

#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum InputKind {
    Shape {
        sub: SubId,
        delta: Delta,
    },
    ShapeState {
        sub: SubId,
        state: SyncState,
    },
    /// Parsed durable-stream values, in stream order, from one reply.
    Live {
        sub: SubId,
        values: Vec<StreamValue>,
        received_at: Instant,
    },
    LiveState {
        sub: SubId,
        status: LiveStatus,
    },
    /// The one reply to a post.
    Posted {
        write: WriteId,
        result: Result<Posted, ApiError>,
    },
    /// A 401 on any request made with this credential epoch.
    AuthRejected {
        epoch: Epoch,
    },
    Auth(AuthInput),
}

impl Input {
    /// When the bytes behind this input arrived, for the live-to-frame budget.
    pub fn received_at(&self) -> Option<Instant> {
        match &self.0 {
            InputKind::Shape { delta, .. } => Some(delta.received_at),
            InputKind::Live { received_at, .. } => Some(*received_at),
            InputKind::ShapeState { .. }
            | InputKind::LiveState { .. }
            | InputKind::Posted { .. }
            | InputKind::AuthRejected { .. }
            | InputKind::Auth(_) => None,
        }
    }
}

/// What an apply or a tick did that the shell may react to.
#[derive(Debug, Default)]
pub struct Applied {
    /// The screen may look different; draw.
    pub dirty: bool,
    pub settled: Vec<Settled>,
}

pub struct Client {
    environment: Environment,
    auth: Auth,
    store: Store,
    writes: Ledger,
    focus: Focus,
    /// What the driver runs now, by what it is for.
    running: BTreeMap<Want, SubId>,
    /// The same, by generation, so `apply` drops a stale input in O(1).
    running_by_sub: HashMap<SubId, Want>,
    next_sub: u64,
    outbox: Vec<Cmd>,
}

impl Client {
    /// Pure: no I/O. `saved` is the shell's one startup read of the session file.
    pub fn new(
        environment: Environment,
        saved: Result<Option<SavedSession>, SessionFileError>,
        focus: Focus,
    ) -> Self {
        let (auth, effects) = Auth::start(saved);
        let mut client = Self {
            environment,
            auth,
            store: Store::default(),
            writes: Ledger::default(),
            focus,
            running: BTreeMap::new(),
            running_by_sub: HashMap::new(),
            next_sub: 0,
            outbox: Vec::new(),
        };
        client.push_auth(effects);
        client.reconcile();
        client
    }

    /// Commands for the driver, in order. Only the loop's edge calls this.
    pub fn drain_cmds(&mut self) -> std::vec::Drain<'_, Cmd> {
        self.outbox.drain(..)
    }

    /// States what the user looks at. Idempotent: the same focus queues nothing.
    pub fn focus(&mut self, focus: Focus) {
        if self.focus != focus {
            self.focus = focus;
            self.reconcile();
        }
    }

    pub fn apply(&mut self, input: Input, now: Instant) -> Applied {
        // TODO:
        // Shape{sub, delta}: want = running_by_sub[sub] else drop (stale generation);
        //   store.apply(route, delta), where the journey that owns the route updates its tables
        //   and derived state; settled = writes.observe(route, store, now); reconcile(), since
        //   a shape turning Live releases gated wants (the live reader after events, Home
        //   after the session's shapes).
        // ShapeState: store.set_state; reconcile().
        // Live{..}: the sessions journey applies the values to the session's live text.
        // LiveState: set the live status.
        // Posted: writes.posted(..) -> settled.
        // AuthRejected{epoch}: auth.rejected(epoch) -> effects into the outbox.
        // Auth(input): auth.on_input -> effects; on a new credential,
        //   writes.resume_after_sign_in() -> posts into the outbox.
        let _ = (input, now, &self.running_by_sub);
        todo!()
    }

    /// Timers: the unconfirmed threshold and pruning settled writes. The loop calls it at
    /// `next_deadline` and at least every second while relative ages are on screen.
    pub fn tick(&mut self, now: Instant) -> Applied {
        let _ = now;
        todo!()
    }

    pub fn next_deadline(&self) -> Option<Instant> {
        self.writes.next_deadline()
    }

    /// Submits composed text to `target`. Applies `submit-with-approval-check`,
    /// `queue-vs-send-capability`, and prompt access before anything is posted. On refusal the
    /// text comes back in the error so the composer keeps it.
    pub fn submit(
        &mut self,
        target: SessionTarget,
        text: String,
        delivery: Delivery,
    ) -> Result<Submitted, SubmitRefused> {
        // TODO: the sessions journey checks the rules against its tables and builds the
        // WriteKind (a send with one fresh UUIDv7, or a deny with the text as feedback);
        // writes.open(target, kind, now) -> Post into the outbox.
        let _ = (target, text, delivery);
        todo!()
    }

    /// Sends an unresolved send's text again as a new message with a new id. The user's
    /// choice, never automatic: the first one may have committed (ADR 0011).
    pub fn resend(&mut self, write: WriteId) -> Result<Submitted, ResendRefused> {
        let _ = write;
        todo!()
    }

    /// Answers one approval of `target`'s session.
    pub fn answer(
        &mut self,
        target: SessionTarget,
        approval: ApprovalId,
        decision: Decision,
    ) -> Result<WriteId, AnswerRefused> {
        let _ = (target, approval, decision);
        todo!()
    }

    /// `Y`: approves every approval pending now in `target`'s session (ADR-45). Later ones
    /// still wait.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "scaffold: the filled-in body moves it"
    )]
    pub fn approve_all(&mut self, target: SessionTarget) -> Vec<Result<WriteId, AnswerRefused>> {
        let _ = target;
        todo!()
    }

    #[expect(
        clippy::needless_pass_by_value,
        reason = "scaffold: the filled-in body moves it"
    )]
    pub fn interrupt(&mut self, target: SessionTarget) -> WriteId {
        let _ = target;
        todo!()
    }

    pub fn sign_in(&mut self) {
        let effects = self.auth.begin_sign_in();
        self.push_auth(effects);
    }

    pub fn cancel_sign_in(&mut self) {
        let effects = self.auth.cancel_sign_in();
        self.push_auth(effects);
    }

    /// Ends the TUI's own session and removes its file. The CLI's file is out of reach.
    pub fn sign_out(&mut self) {
        let effects = self.auth.sign_out();
        self.push_auth(effects);
    }

    pub fn auth(&self) -> &AuthState {
        &self.auth.state
    }

    pub fn environment(&self) -> &Environment {
        &self.environment
    }

    /// Writes whose outcome is unknown; quitting asks once while there are any.
    pub fn quit_risk(&self) -> Option<QuitRisk> {
        self.writes.quit_risk()
    }

    pub(crate) fn store(&self) -> &Store {
        &self.store
    }

    pub(crate) fn ledger(&self) -> &Ledger {
        &self.writes
    }

    fn push_auth(&mut self, effects: Vec<AuthEffect>) {
        self.outbox
            .extend(effects.into_iter().map(|e| Cmd(CmdKind::Auth(e))));
    }

    /// The readers this focus needs, in priority order. Each focus variant's journey decides;
    /// Home's shapes join once everything focused is live, and stay warm after.
    fn wanted(&self) -> Vec<Want> {
        // TODO: then add Tasks and Sessions when every focused shape is Live, or when they
        // already run.
        match &self.focus {
            Focus::Home(_) => crate::home::wanted_for_home(),
            Focus::Task { task, approvals_of } => {
                crate::home::wanted_for_task(task, approvals_of.as_ref())
            }
            Focus::Session(target) => crate::sessions::wanted(target, &self.store),
        }
    }

    /// Diffs `wanted` against `running`: starts what is missing with a fresh `SubId`, stops
    /// what is no longer wanted and drops its rows. Running it twice queues nothing the second
    /// time.
    fn reconcile(&mut self) {
        // TODO: for want in wanted - running: sub = SubId(next_sub++); store.open(want);
        //   outbox Start{sub, want}. For (want, sub) in running - wanted: outbox Stop{sub};
        //   store.close(want). Keep running_by_sub in step.
        let _ = (self.wanted(), &mut self.running, &mut self.next_sub);
        todo!()
    }
}
