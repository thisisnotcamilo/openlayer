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

#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap};
use std::time::{Instant, SystemTime};

use crate::auth::{Auth, AuthEffect, AuthInput, AuthState, Epoch, SavedSession};
use crate::board::TaskScope;
use crate::domain::{ApprovalId, Decision, SessionId, TaskId};
use crate::env::Environment;
use crate::error::{ApiError, SessionFileError};
use crate::sessions::live::{LiveStatus, StreamValue};
use crate::store::Store;
use crate::sync::{Delta, Route, SyncState};
use crate::writes::{
    AnswerRefused, Delivery, Ledger, Post, Posted, QueuedRefused, QuitRisk, ResendRefused,
    SessionTarget, Settled, SubmitRefused, Submitted, WriteId, WriteKind,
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
pub(crate) enum Want {
    Shape(Route),
    Live(SessionId),
}

/// An effect for the driver. Opaque to the shell: it can only pass it on. No `Debug`, since
/// an auth effect carries the credential.
pub struct Cmd(pub(crate) CmdKind);

pub(crate) enum CmdKind {
    Start {
        sub: SubId,
        want: Want,
    },
    Stop {
        sub: SubId,
    },
    Post(Post),
    Auth(AuthEffect),
    /// `auth.session.me` with the credential of `epoch`, for the mine scope and prompt access.
    FetchMe {
        epoch: Epoch,
    },
}

/// Something the driver learned. Opaque to the shell: it can only pass it to `Client::apply`.
/// No `Debug`, since a sign-in input carries the new session.
pub struct Input(pub(crate) InputKind);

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
    /// `auth.session.me` answered for the credential of `epoch`. The driver retries a
    /// transient failure itself, so an `Err` here means its task died.
    Me {
        epoch: Epoch,
        user_id: Result<String, ApiError>,
    },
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
            | InputKind::Auth(_)
            | InputKind::Me { .. } => None,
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
    pub(crate) auth: Auth,
    /// The signed-in user's id, from `auth.session.me`; `None` until it answers.
    me: Option<String>,
    store: Store,
    writes: Ledger,
    pub(crate) focus: Focus,
    /// What the driver runs now, by what it is for.
    pub(crate) running: BTreeMap<Want, SubId>,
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
            me: None,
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
            self.rebuild_home_list();
        }
    }

    pub fn apply(&mut self, input: Input, now: Instant) -> Applied {
        let mut applied = Applied {
            dirty: true,
            settled: Vec::new(),
        };
        match input.0 {
            InputKind::Shape { sub, delta } => {
                let Some(Want::Shape(route)) = self.running_by_sub.get(&sub).cloned() else {
                    return Applied::default();
                };
                self.store.apply(&route, delta);
                if route.is_home() {
                    self.rebuild_home_list();
                }
                applied.settled = self.writes.observe(&route, &self.store, now);
                // A shape's first batch releases gated wants: the live reader after events,
                // Home's shapes after the focused ones.
                self.reconcile();
            }
            InputKind::ShapeState { sub, state } => match self.running_by_sub.get(&sub).cloned() {
                Some(Want::Shape(route)) => self.store.set_state(&route, state),
                // shortcut: a panicked live reader reports the shapes' terminal state and is
                // not restarted, so a reader that panics at once cannot spin; restart it with
                // backoff once LiveStatus gets a terminal variant.
                Some(Want::Live(_)) | None => return Applied::default(),
            },
            InputKind::Live {
                sub,
                values,
                received_at,
            } => {
                let Some(Want::Live(session)) = self.running_by_sub.get(&sub).cloned() else {
                    return Applied::default();
                };
                match self
                    .store
                    .sessions
                    .apply_live(&session, values, received_at)
                {
                    Ok(changed) => applied.dirty = changed,
                    // A delta is lost for good: a fresh reader re-hydrates from the start.
                    Err(_gap) => self.restart_live(&session),
                }
            }
            InputKind::LiveState { sub, status } => {
                let Some(Want::Live(session)) = self.running_by_sub.get(&sub) else {
                    return Applied::default();
                };
                if let Some(live) = self
                    .store
                    .sessions
                    .followed
                    .get_mut(session)
                    .and_then(|followed| followed.live.as_mut())
                {
                    applied.dirty = live.status != status;
                    live.status = status;
                }
            }
            InputKind::Posted { write, result } => {
                applied.settled = self.writes.posted(write, result, &self.store, now);
            }
            InputKind::AuthRejected { epoch } => {
                let effects = self.auth.rejected(epoch);
                self.push_auth(effects);
            }
            InputKind::Auth(input) => {
                let effects = self.auth.on_input(input);
                self.push_auth(effects);
            }
            InputKind::Me { epoch, user_id } => {
                let current = self.auth.current.as_ref().map(|c| c.epoch);
                match user_id {
                    Ok(user_id) if current == Some(epoch) => {
                        self.me = Some(user_id);
                        self.rebuild_home_list();
                    }
                    _ => return Applied::default(),
                }
            }
        }
        applied
    }

    /// Timers: the unconfirmed threshold and pruning settled writes. The loop calls it at
    /// `next_deadline` and at least every second while relative ages are on screen.
    pub fn tick(&mut self, now: Instant) -> Applied {
        let posts = self.writes.tick(now);
        self.outbox
            .extend(posts.into_iter().map(|post| Cmd(CmdKind::Post(post))));
        Applied {
            dirty: true,
            settled: Vec::new(),
        }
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
        let kind = crate::sessions::submit(
            &self.store,
            &self.writes,
            &target,
            text,
            delivery,
            self.me.as_deref(),
            wall_clock_ms(),
        )?;
        let denied = match &kind {
            WriteKind::Answer { approval, .. } => Some(approval.clone()),
            WriteKind::Send { .. }
            | WriteKind::Interrupt
            | WriteKind::RemoveQueued { .. }
            | WriteKind::SendQueuedNow { .. } => None,
        };
        let write = self.open(target, kind);
        Ok(match denied {
            Some(approval) => Submitted::DeniedApproval { write, approval },
            None => Submitted::Sending(write),
        })
    }

    /// Sends an unresolved send's text again as a new message with a new id. The user's
    /// choice, never automatic: the first one may have committed (ADR 0011).
    pub fn resend(&mut self, write: WriteId) -> Result<Submitted, ResendRefused> {
        let (target, text) = self
            .writes
            .take_unresolved(write)
            .ok_or(ResendRefused::NotUnresolved)?;
        self.submit(target, text, Delivery::Send)
            .map_err(ResendRefused::Submit)
    }

    /// Answers one approval of `target`'s session.
    pub fn answer(
        &mut self,
        target: SessionTarget,
        approval: ApprovalId,
        decision: Decision,
    ) -> Result<WriteId, AnswerRefused> {
        let kind = crate::sessions::answer(&self.store, &self.writes, &target, approval, decision)?;
        Ok(self.open(target, kind))
    }

    /// `Y`: approves every approval pending now in `target`'s session (ADR-45). Later ones
    /// still wait.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "takes its target by value like every other write, though it answers by clones"
    )]
    pub fn approve_all(&mut self, target: SessionTarget) -> Vec<Result<WriteId, AnswerRefused>> {
        let pending: Vec<ApprovalId> = self
            .store
            .sessions
            .followed(&target.session)
            .map(|followed| followed.transcript.pending_approvals())
            .unwrap_or_default()
            .iter()
            .filter(|approval| !self.writes.answering(&approval.id))
            .map(|approval| approval.id.clone())
            .collect();
        pending
            .into_iter()
            .map(|approval| self.answer(target.clone(), approval, Decision::Approve))
            .collect()
    }

    pub fn interrupt(&mut self, target: SessionTarget) -> WriteId {
        self.open(target, WriteKind::Interrupt)
    }

    /// Takes a pending queued message off `target`'s queue. It leaves the queue at once and
    /// comes back if the server refuses.
    pub fn remove_queued(
        &mut self,
        target: SessionTarget,
        queued: &str,
    ) -> Result<WriteId, QueuedRefused> {
        let kind = crate::sessions::take_queued(&self.store, &self.writes, &target, queued)
            .map(|queued| WriteKind::RemoveQueued { queued })?;
        Ok(self.open(target, kind))
    }

    /// Delivers a pending queued message now, interrupting the turn if the agent works.
    pub fn send_queued_now(
        &mut self,
        target: SessionTarget,
        queued: &str,
    ) -> Result<WriteId, QueuedRefused> {
        let kind = crate::sessions::take_queued(&self.store, &self.writes, &target, queued)
            .map(|queued| WriteKind::SendQueuedNow { queued })?;
        Ok(self.open(target, kind))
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

    /// Queues auth effects. A new credential also asks who signed in, and reposts the writes
    /// a 401 parked: a 401 means nothing committed, so the same request is safe.
    fn push_auth(&mut self, effects: Vec<AuthEffect>) {
        for effect in effects {
            let installed = match &effect {
                AuthEffect::Use(Some(credential)) => Some(credential.epoch),
                _ => None,
            };
            self.outbox.push(Cmd(CmdKind::Auth(effect)));
            if let Some(epoch) = installed {
                self.outbox.push(Cmd(CmdKind::FetchMe { epoch }));
                let posts = self.writes.resume_after_sign_in();
                self.outbox
                    .extend(posts.into_iter().map(|post| Cmd(CmdKind::Post(post))));
            }
        }
    }

    fn open(&mut self, target: SessionTarget, kind: WriteKind) -> WriteId {
        let (write, post) = self.writes.open(target, kind);
        self.outbox.push(Cmd(CmdKind::Post(post)));
        write
    }

    /// Home's list for the focused scope, the mine scope read as the signed-in user. Only
    /// while Home is focused; focusing Home rebuilds it.
    fn rebuild_home_list(&mut self) {
        if let Focus::Home(scope) = &self.focus {
            let scope = TaskScope {
                current_user_id: self.me.clone().or_else(|| scope.current_user_id.clone()),
                ..scope.clone()
            };
            self.store.home.rebuild_list(&scope);
        }
    }

    /// Stops the session's live reader and starts a fresh one, which hydrates the stream again
    /// and starts from empty live text.
    fn restart_live(&mut self, session: &SessionId) {
        let want = Want::Live(session.clone());
        if let Some(sub) = self.running.remove(&want) {
            self.running_by_sub.remove(&sub);
            self.outbox.push(Cmd(CmdKind::Stop { sub }));
            self.store.close(&want);
        }
        self.reconcile();
    }

    /// The readers this focus needs, in priority order. Each focus variant's journey decides;
    /// Home's shapes join once everything focused has loaded, and stay warm after.
    fn wanted(&self) -> Vec<Want> {
        let mut wants = match &self.focus {
            Focus::Home(_) => crate::home::wanted_for_home(),
            Focus::Task { task, approvals_of } => {
                crate::home::wanted_for_task(task, approvals_of.as_ref())
            }
            Focus::Session(target) => crate::sessions::wanted(target, &self.store),
        };
        let focused_loaded = wants.iter().all(|want| match want {
            Want::Shape(route) => self.store.health(route).is_some_and(|h| h.loaded),
            Want::Live(_) => true,
        });
        for home in crate::home::wanted_for_home() {
            if !wants.contains(&home) && (focused_loaded || self.running.contains_key(&home)) {
                wants.push(home);
            }
        }
        wants
    }

    /// Diffs `wanted` against `running`: starts what is missing with a fresh `SubId`, stops
    /// what is no longer wanted and drops its rows. Running it twice queues nothing the second
    /// time.
    fn reconcile(&mut self) {
        let wanted = self.wanted();
        let stale: Vec<Want> = self
            .running
            .keys()
            .filter(|want| !wanted.contains(want))
            .cloned()
            .collect();
        for want in stale {
            if let Some(sub) = self.running.remove(&want) {
                self.running_by_sub.remove(&sub);
                self.outbox.push(Cmd(CmdKind::Stop { sub }));
                self.store.close(&want);
            }
        }
        for want in wanted {
            if self.running.contains_key(&want) {
                continue;
            }
            let sub = SubId(self.next_sub);
            self.next_sub += 1;
            self.store.open(&want);
            self.running.insert(want.clone(), sub);
            self.running_by_sub.insert(sub, want.clone());
            self.outbox.push(Cmd(CmdKind::Start { sub, want }));
        }
    }
}

/// The wall clock for the multiplayer window, which the server compares in epoch ms.
fn wall_clock_ms() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}
