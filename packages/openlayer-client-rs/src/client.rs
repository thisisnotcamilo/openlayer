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

use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Instant, SystemTime};

use crate::api::ResolveCommentsRequest;
use crate::artifacts::{
    ArtifactsFocus, BodyKey, BodySource, BodyState, CommentRefused, DeliverRefused, Delivered,
    DeliveryRoute, FeedbackRoute, ResolveRefused, ReviewAccess, ReviewContent, Selection,
};
use crate::auth::{Auth, AuthEffect, AuthInput, AuthState, Epoch, SavedSession};
use crate::board::TaskScope;
use crate::domain::{
    ApprovalId, ArtifactId, ArtifactKind, CommentId, CommentKind, Decision, Member, SessionId,
    TaskId,
};
use crate::env::Environment;
use crate::error::{ApiError, SessionFileError};
use crate::feedback::ExportMode;
use crate::sessions::SessionPatch;
use crate::sessions::live::{LiveStatus, StreamValue};
use crate::store::Store;
use crate::sync::{Delta, Route, SyncState};
use crate::writes::{
    AnswerRefused, ArtifactTarget, ArtifactWrite, Delivery, FollowUp, Ledger, Post, Posted,
    QueuedRefused, QuitRisk, ResendRefused, SessionTarget, Settled, SubmitRefused, Submitted,
    WriteId, WriteKind, WriteStatus,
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
    /// approval, so `y`, `n`, and `Y` there answer from that session's approvals shape.
    /// Declared here, not subscribed by a side effect of moving the cursor. The
    /// home journey; `artifacts` is the artifacts journey's half (slice B).
    Task {
        task: TaskId,
        approvals_of: Option<SessionId>,
        artifacts: ArtifactsFocus,
    },
    /// One open session. The task is required: a session's writes never infer it. The
    /// sessions journey; `artifacts` is the artifact pane beside it (slice B).
    Session {
        target: SessionTarget,
        artifacts: ArtifactsFocus,
    },
}

impl Focus {
    /// A session with its artifact pane hidden: slice A's focus.
    pub fn session(target: SessionTarget) -> Self {
        Self::Session {
            target,
            artifacts: ArtifactsFocus::Hidden,
        }
    }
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
    /// One artifact body at one content hash (slice B): parsed off the loop thread, fetched
    /// first when it lives in object storage. Runs once, retrying transient faults itself; its
    /// result stays in the store while the want does.
    Body(BodyKey),
}

/// An effect for the driver. Opaque to the shell: it can only pass it on. No `Debug`, since
/// an auth effect carries the credential.
pub struct Cmd(pub(crate) CmdKind);

pub(crate) enum CmdKind {
    Start {
        sub: SubId,
        want: Want,
    },
    /// Starts a `Want::Body`: the source tells the driver whether to fetch first, and the kind
    /// how to parse.
    Load {
        sub: SubId,
        key: BodyKey,
        kind: ArtifactKind,
        source: BodySource,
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
    /// `organization.members.list` with the credential of `epoch`, for owner names.
    FetchMembers {
        epoch: Epoch,
    },
    /// `hosts.alias.list` with the credential of `epoch`, for host labels.
    FetchHostAliases {
        epoch: Epoch,
    },
    /// `agentCommands.discoverWorkspace`: asks `host` to report Claude Code's commands for
    /// `workspace`. Its answer arrives as a row of the slash commands shape.
    DiscoverCommands {
        host: String,
        workspace: String,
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
    /// A body load's progress or end.
    Body {
        sub: SubId,
        state: BodyState,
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
        user: Result<Me, ApiError>,
    },
    /// `organization.members.list` answered for the credential of `epoch`.
    Members {
        epoch: Epoch,
        members: Vec<Member>,
    },
    /// `hosts.alias.list` answered for the credential of `epoch`: host id to nickname.
    HostAliases {
        epoch: Epoch,
        aliases: HashMap<String, String>,
    },
}

/// The signed-in user, from `auth.session.me`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Me {
    pub(crate) id: String,
    /// The name the web's member lookup shows on this user's comments.
    pub(crate) display_name: String,
}

impl Me {
    #[cfg(any(test, feature = "fixtures"))]
    pub(crate) fn fixture(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            display_name: "Fixture User".to_owned(),
        }
    }
}

impl Input {
    /// When the bytes behind this input arrived, for the live-to-frame budget.
    pub fn received_at(&self) -> Option<Instant> {
        match &self.0 {
            InputKind::Shape { delta, .. } => Some(delta.received_at),
            InputKind::Live { received_at, .. } => Some(*received_at),
            InputKind::ShapeState { .. }
            | InputKind::Body { .. }
            | InputKind::LiveState { .. }
            | InputKind::Posted { .. }
            | InputKind::AuthRejected { .. }
            | InputKind::Auth(_)
            | InputKind::Me { .. }
            | InputKind::Members { .. }
            | InputKind::HostAliases { .. } => None,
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
    /// The signed-in user, from `auth.session.me`; `None` until it answers.
    me: Option<Me>,
    store: Store,
    writes: Ledger,
    pub(crate) focus: Focus,
    /// What the driver runs now, by what it is for.
    pub(crate) running: BTreeMap<Want, SubId>,
    /// The same, by generation, so `apply` drops a stale input in O(1).
    running_by_sub: HashMap<SubId, Want>,
    next_sub: u64,
    outbox: Vec<Cmd>,
    /// The hosts and workspaces asked to report their commands in this run, so each is asked
    /// once (useDiscoverWorkspaceAgentCommands, `retry: false`).
    discovered: HashSet<(String, String)>,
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
            discovered: HashSet::new(),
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
            self.rebuild_review();
            self.discover_commands();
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
                let review = matches!(
                    route,
                    Route::TaskArtifacts(_) | Route::TaskArtifactComments(_)
                );
                self.store.apply(&route, delta);
                if route.is_home() {
                    self.rebuild_home_list();
                }
                applied.settled = self.writes.observe(&route, &self.store, now);
                self.post_due();
                // After the follow-ups open, so a resolve due now draws its threads resolved.
                if review || !applied.settled.is_empty() {
                    self.rebuild_review();
                }
                // A shape's first batch releases gated wants: the live reader after events,
                // Home's shapes after the focused ones.
                self.reconcile();
                self.discover_commands();
            }
            InputKind::ShapeState { sub, state } => match self.running_by_sub.get(&sub).cloned() {
                Some(Want::Shape(route)) => self.store.set_state(&route, state),
                // shortcut: a panicked live reader reports the shapes' terminal state and is
                // not restarted, so a reader that panics at once cannot spin; restart it with
                // backoff once LiveStatus gets a terminal variant.
                // A body load reports through `InputKind::Body`, never a shape state.
                Some(Want::Live(_) | Want::Body(_)) | None => return Applied::default(),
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
            InputKind::Body { sub, state } => {
                let Some(Want::Body(key)) = self.running_by_sub.get(&sub).cloned() else {
                    return Applied::default();
                };
                self.store.artifacts.bodies.insert(key, state);
                // A ready markdown body releases its embeds' loads and gets its review.
                self.reconcile();
                self.rebuild_review();
            }
            InputKind::Posted { write, result } => {
                applied.settled = self.writes.posted(write, result, &self.store, now);
                self.post_due();
                // A refused comment leaves the review and a refused resolve reopens its threads.
                self.rebuild_review();
            }
            InputKind::AuthRejected { epoch } => {
                let effects = self.auth.rejected(epoch);
                self.push_auth(effects);
            }
            InputKind::Auth(input) => {
                let effects = self.auth.on_input(input);
                self.push_auth(effects);
            }
            lookup @ (InputKind::Me { .. }
            | InputKind::Members { .. }
            | InputKind::HostAliases { .. }) => {
                if !self.found(lookup) {
                    return Applied::default();
                }
            }
        }
        applied
    }

    /// Who signed in, the members, or the host nicknames, for the current credential only.
    /// Returns whether it was taken.
    fn found(&mut self, lookup: InputKind) -> bool {
        let current = self.auth.current.as_ref().map(|c| c.epoch);
        match lookup {
            InputKind::Me {
                epoch,
                user: Ok(user),
            } if current == Some(epoch) => {
                self.me = Some(user);
                self.rebuild_home_list();
                self.rebuild_review();
            }
            InputKind::Members { epoch, members } if current == Some(epoch) => {
                self.store.home.members = Some(members);
                self.rebuild_review();
            }
            InputKind::HostAliases { epoch, aliases } if current == Some(epoch) => {
                self.store.home.host_aliases = aliases;
            }
            _ => return false,
        }
        true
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
            self.me_id(),
            wall_clock_ms(),
        )?;
        let denied = match &kind {
            WriteKind::Answer { approval, .. } => Some(approval.clone()),
            WriteKind::Send { .. }
            | WriteKind::Interrupt
            | WriteKind::RemoveQueued { .. }
            | WriteKind::SendQueuedNow { .. }
            | WriteKind::EditQueued { .. }
            | WriteKind::UpdateSession { .. } => None,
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

    /// `Y`: approves every approval pending now in `target`'s session. Later ones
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

    /// Replaces a pending queued message's text. The queue shows the edit at once and the
    /// old text again if the server refuses, as for a message already delivered.
    pub fn edit_queued(
        &mut self,
        target: SessionTarget,
        queued: &str,
        text: String,
    ) -> Result<WriteId, QueuedRefused> {
        if text.trim().is_empty() {
            return Err(QueuedRefused::Empty);
        }
        let queued = crate::sessions::take_queued(&self.store, &self.writes, &target, queued)?;
        Ok(self.open(target, WriteKind::EditQueued { queued, text }))
    }

    /// Changes the session's fields in `patch` (`sessions.update`). Its views show the patch
    /// at once and the row as it was if the server refuses (`session-mutations-optimistic`).
    pub fn update_session(&mut self, target: SessionTarget, patch: SessionPatch) -> WriteId {
        self.open(target, WriteKind::UpdateSession { patch })
    }

    /// Comments on the blocks of `selection`: a new thread whose anchor the core builds on the
    /// version the user saw. The comment shows at once in the review, pending, and confirms
    /// when its row arrives (`comment-v2-optimistic`). A refusal hands the text back.
    pub fn comment(
        &mut self,
        selection: &Selection,
        text: String,
        kind: CommentKind,
    ) -> Result<WriteId, CommentRefused> {
        let access = self.review_access(&selection.artifact);
        let review = self.store.artifacts.review(&selection.artifact);
        let (target, write) =
            crate::artifacts::comment_write(review, selection, text, kind, access)?;
        Ok(self.open_artifact_write(target, write))
    }

    /// Resolves threads of the artifact under review (`r` on a thread, or again after a
    /// refused resolve). They show resolved at once and reopen if the server refuses.
    pub fn resolve(
        &mut self,
        artifact: &ArtifactId,
        roots: &[CommentId],
    ) -> Result<WriteId, ResolveRefused> {
        let access = self.review_access(artifact);
        let review = self.store.artifacts.review(artifact);
        let (target, write) = crate::artifacts::resolve_write(review, roots, access)?;
        Ok(self.open_artifact_write(target, write))
    }

    /// Delivers the open threads of `artifact`. The export comes from the core's
    /// own review, so no caller can choose the comments, and `route` comes from the screen, so
    /// the target is its one session identity. A send when the session is idle, a queue while
    /// it works, never the deny of a pending approval. With `ExportMode::SendAndResolve` the
    /// send carries the resolve of exactly the exported roots as its follow-up.
    pub fn deliver_feedback(
        &mut self,
        route: FeedbackRoute,
        artifact: &ArtifactId,
        mode: ExportMode,
    ) -> Result<Delivered, DeliverRefused> {
        let review = self.store.artifacts.review(artifact);
        let Some((review, projection)) = review.and_then(|review| match &review.content {
            ReviewContent::Markdown { projection, .. } => Some((review, projection)),
            ReviewContent::Unthreaded => None,
        }) else {
            return Err(DeliverRefused::NotReviewable);
        };
        let saving = self
            .writes
            .pending_comments(artifact)
            .any(|pending| pending.status != WriteStatus::Refused);
        if saving {
            return Err(DeliverRefused::CommentsSaving);
        }
        let Some((_, row)) = self.store.artifacts.row(artifact) else {
            return Err(DeliverRefused::NotReviewable);
        };
        let exported = projection.export(&row.file_name, mode);
        if exported.root_comment_ids.is_empty() {
            return Err(DeliverRefused::NoOpenThreads);
        }
        let session = match &route {
            FeedbackRoute::Session(target) => {
                self.store.home.session(&target.task, &target.session)
            }
            FeedbackRoute::Task => None,
        };
        let prompt = session.is_some_and(|session| {
            !crate::sessions::access::cannot_prompt(session, self.me_id(), wall_clock_ms())
        });
        let delivery = match crate::artifacts::delivery_route(row, &route, session, prompt)? {
            DeliveryRoute::Copy(why) => {
                let text = projection.export(&row.file_name, ExportMode::Send).markdown;
                return Ok(Delivered::Copy { text, why });
            }
            DeliveryRoute::Send => Delivery::Send,
            DeliveryRoute::Queue => Delivery::Queue,
        };
        let FeedbackRoute::Session(target) = route else {
            return Err(DeliverRefused::NotLoaded);
        };
        if self.writes.sending(&target.session, artifact) {
            return Err(DeliverRefused::AlreadySending);
        }
        let then = (mode == ExportMode::SendAndResolve).then(|| FollowUp {
            target: review.target.clone(),
            kind: ArtifactWrite::Resolve {
                request: ResolveCommentsRequest {
                    artifact: artifact.clone(),
                    roots: exported.root_comment_ids.clone(),
                },
            },
        });
        let kind = WriteKind::feedback(
            artifact.clone(),
            target.session.clone(),
            exported.markdown,
            delivery,
        );
        let (write, post) = match then {
            Some(then) => self.writes.open_then(target, kind, then),
            None => self.writes.open(target, kind),
        };
        self.outbox.push(Cmd(CmdKind::Post(post)));
        Ok(Delivered::Sending {
            write,
            queued: delivery == Delivery::Queue,
        })
    }

    /// Loads a body again (`:reload`): restarts the want of each version of `artifact` with a
    /// fresh generation. The binary forgets its render faults for the artifact on its own.
    pub fn reload_body(&mut self, artifact: &ArtifactId) {
        let stale: Vec<Want> = self
            .running
            .keys()
            .filter(|want| matches!(want, Want::Body(key) if &key.artifact == artifact))
            .cloned()
            .collect();
        for want in stale {
            if let Some(sub) = self.running.remove(&want) {
                self.running_by_sub.remove(&sub);
                self.outbox.push(Cmd(CmdKind::Stop { sub }));
                self.store.close(&want);
            }
        }
        self.reconcile();
        self.rebuild_review();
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
                // It may belong to another user, so nothing the last one was told still holds.
                self.me = None;
                self.store.home.members = None;
                self.store.home.host_aliases.clear();
                self.rebuild_home_list();
                self.rebuild_review();
                self.outbox.push(Cmd(CmdKind::FetchMe { epoch }));
                self.outbox.push(Cmd(CmdKind::FetchMembers { epoch }));
                self.outbox.push(Cmd(CmdKind::FetchHostAliases { epoch }));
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

    /// Opens a comment or resolve and redraws the review with it pending.
    fn open_artifact_write(&mut self, target: ArtifactTarget, kind: ArtifactWrite) -> WriteId {
        let (write, post) = self.writes.open_artifact(target, kind);
        self.outbox.push(Cmd(CmdKind::Post(post)));
        self.rebuild_review();
        write
    }

    /// The organization's members, `None` until they load.
    pub fn members(&self) -> Option<&[Member]> {
        self.store.home.members.as_deref()
    }

    /// The signed-in user's id, once `auth.session.me` answered.
    pub fn user_id(&self) -> Option<&str> {
        self.me_id()
    }

    pub(crate) fn me_id(&self) -> Option<&str> {
        self.me.as_ref().map(|me| me.id.as_str())
    }

    /// What the signed-in user may do on `artifact`; nothing until its row and the user are
    /// known.
    pub(crate) fn review_access(&self, artifact: &ArtifactId) -> ReviewAccess {
        self.store.artifacts.row(artifact).map_or(
            ReviewAccess {
                comment: false,
                resolve: false,
            },
            |(_, row)| crate::artifacts::owner_access(row, self.me_id()),
        )
    }

    /// Home's list for the focused scope, the mine scope read as the signed-in user. Only
    /// while Home is focused; focusing Home rebuilds it.
    fn rebuild_home_list(&mut self) {
        if let Focus::Home(scope) = &self.focus {
            let scope = TaskScope {
                current_user_id: self
                    .me_id()
                    .map(str::to_owned)
                    .or_else(|| scope.current_user_id.clone()),
                ..scope.clone()
            };
            self.store.home.rebuild_list(&scope);
        }
    }

    /// Opens the follow-ups that became due, such as the resolve of a send-and-resolve whose
    /// send was just accepted, and queues their posts.
    fn post_due(&mut self) {
        let posts = self.writes.take_due();
        self.outbox
            .extend(posts.into_iter().map(|post| Cmd(CmdKind::Post(post))));
    }

    /// The review of the artifact on screen, right after anything it derives from changed:
    /// its task's rows, its body, or one of its review writes.
    fn rebuild_review(&mut self) {
        let artifacts = match &self.focus {
            Focus::Task { artifacts, .. } | Focus::Session { artifacts, .. } => artifacts,
            Focus::Home(_) => return,
        };
        let members = self.store.home.members.as_deref().unwrap_or_default();
        self.store
            .artifacts
            .rebuild_review(artifacts, &self.writes, self.me.as_ref(), members);
    }

    /// Asks the open session's host to report the commands of the session's working directory
    /// when the slash commands shape has loaded without them, once per host and directory
    /// per run. The web asks only for Claude Code.
    fn discover_commands(&mut self) {
        let Focus::Session { target, .. } = &self.focus else {
            return;
        };
        let Some(session) = self.store.home.session(&target.task, &target.session) else {
            return;
        };
        let workspace = session.working_directory.as_deref().map(str::trim);
        let (Some(host), Some(workspace)) = (
            session.host_id.as_deref(),
            workspace.filter(|path| !path.is_empty()),
        ) else {
            return;
        };
        let Some(reported) = self
            .store
            .sessions
            .slash_commands
            .as_ref()
            .filter(|reported| reported.health.loaded)
        else {
            return;
        };
        let known = reported.table.rows().iter().any(|row| {
            row.host_id == host
                && row.agent == session.coding_agent
                && row.workspace_path == workspace
        });
        let wanted = (host.to_owned(), workspace.to_owned());
        if session.coding_agent == "claude" && !known && self.discovered.insert(wanted.clone()) {
            let (host, workspace) = wanted;
            self.outbox
                .push(Cmd(CmdKind::DiscoverCommands { host, workspace }));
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
        let (mut wants, artifacts) = match &self.focus {
            Focus::Home(_) => (crate::home::wanted_for_home(), None),
            Focus::Task {
                task,
                approvals_of,
                artifacts,
            } => (
                crate::home::wanted_for_task(task, approvals_of.as_ref()),
                Some((task, artifacts)),
            ),
            Focus::Session { target, artifacts } => (
                crate::sessions::wanted(target, &self.store),
                Some((&target.task, artifacts)),
            ),
        };
        // The screen's own shapes gate both the artifacts and Home's, so neither delays it.
        let focused_loaded = self.all_loaded(&wants);
        if let Some((task, artifacts)) = artifacts {
            wants.extend(crate::artifacts::wanted(
                task,
                artifacts,
                focused_loaded,
                &self.store.artifacts,
            ));
        }
        for home in crate::home::wanted_for_home() {
            if !wants.contains(&home) && (focused_loaded || self.running.contains_key(&home)) {
                wants.push(home);
            }
        }
        wants
    }

    fn all_loaded(&self, wants: &[Want]) -> bool {
        wants.iter().all(|want| match want {
            Want::Shape(route) => self.store.health(route).is_some_and(|h| h.loaded),
            Want::Live(_) | Want::Body(_) => true,
        })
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
            let cmd = match want {
                Want::Body(key) => {
                    let (kind, source) = self.store.artifacts.body_source(&key);
                    CmdKind::Load {
                        sub,
                        key,
                        kind,
                        source,
                    }
                }
                want @ (Want::Shape(_) | Want::Live(_)) => CmdKind::Start { sub, want },
            };
            self.outbox.push(Cmd(cmd));
        }
    }
}

/// The wall clock for the multiplayer window, which the server compares in epoch ms.
pub(crate) fn wall_clock_ms() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}
