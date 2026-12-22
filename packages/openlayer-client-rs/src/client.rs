//! Every method is synchronous and does no I/O. A method that needs I/O queues a [`Cmd`] in an
//! outbox that the shell's loop drains into the [`crate::Driver`].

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
use crate::commands::SlashCommand;
use crate::domain::{
    ApprovalId, ArtifactId, ArtifactKind, CommentId, CommentKind, Decision, Member,
    QueuedMessageId, SessionId, Task, TaskId,
};
use crate::env::Environment;
use crate::error::{ApiError, SessionFileError};
use crate::feedback::ExportMode;
use crate::sessions::fork::{ForkPoint, ForkRefused};
use crate::sessions::launch::{
    self, Here, LaunchDraft, LaunchInto, LaunchPlan, LaunchRefused, StoredDefaults,
};
use crate::sessions::live::{Gap, LiveStatus, StreamValue};
use crate::sessions::turns::ItemKey;
use crate::sessions::{ForkDraft, SessionPatch};
use crate::store::Store;
use crate::sync::{Delta, Route, SyncState};
use crate::writes::{
    AnswerRefused, ArtifactTarget, ArtifactWrite, Delivery, FollowUp, Ledger, Post, Posted,
    QueuedRefused, QuitRisk, ResendRefused, SessionTarget, Settled, SubmitRefused, Submitted,
    WriteId, WriteKind, WriteStatus,
};

/// What the user is looking at. The shell's screen is the only place a session identity lives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Focus {
    Home(TaskScope),
    /// `approvals_of` is the session under the cursor when it needs approval.
    Task {
        task: TaskId,
        approvals_of: Option<SessionId>,
        artifacts: ArtifactsFocus,
    },
    Session {
        target: SessionTarget,
        artifacts: ArtifactsFocus,
    },
    Launch(LaunchInto),
}

impl Focus {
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

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum Want {
    Shape(Route),
    Live(SessionId),
    /// Runs once, retrying transient faults itself; its result stays in the store while the want
    /// does.
    Body(BodyKey),
}

/// No `Debug`, since an auth effect carries the credential.
pub struct Cmd(pub(crate) CmdKind);

pub(crate) enum CmdKind {
    Start {
        sub: SubId,
        want: Want,
    },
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
    FetchMe {
        epoch: Epoch,
    },
    FetchMembers {
        epoch: Epoch,
    },
    FetchHostAliases {
        epoch: Epoch,
    },
    FetchLaunchDefaults {
        epoch: Epoch,
    },
    /// The answer arrives as a row of the slash commands shape.
    DiscoverCommands {
        host: String,
        workspace: String,
    },
}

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
    Live {
        sub: SubId,
        values: Vec<StreamValue>,
        received_at: Instant,
    },
    LiveState {
        sub: SubId,
        status: LiveStatus,
    },
    Body {
        sub: SubId,
        state: BodyState,
    },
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
    Members {
        epoch: Epoch,
        members: Vec<Member>,
    },
    LaunchDefaults {
        epoch: Epoch,
        defaults: StoredDefaults,
    },
    /// Host id to nickname.
    HostAliases {
        epoch: Epoch,
        aliases: HashMap<String, String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Me {
    pub(crate) id: String,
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
            | InputKind::LaunchDefaults { .. }
            | InputKind::HostAliases { .. } => None,
        }
    }
}

/// What an apply did that the shell may react to.
#[derive(Debug, Default)]
pub struct Applied {
    pub dirty: bool,
    pub settled: Vec<Settled>,
}

pub struct Client {
    environment: Environment,
    pub(crate) auth: Auth,
    me: Option<Me>,
    store: Store,
    writes: Ledger,
    pub(crate) focus: Focus,
    pub(crate) running: BTreeMap<Want, SubId>,
    /// The same, by generation, so `apply` drops a stale input in O(1).
    running_by_sub: HashMap<SubId, Want>,
    next_sub: u64,
    outbox: Vec<Cmd>,
    discovered: HashSet<(String, String)>,
    here: Here,
}

impl Client {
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
            here: Here::default(),
        };
        client.push_auth(effects);
        client.reconcile();
        client
    }

    pub fn drain_cmds(&mut self) -> std::vec::Drain<'_, Cmd> {
        self.outbox.drain(..)
    }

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
                let settlement = self.writes.observe(&route, &self.store, now);
                applied.settled = settlement.settled;
                self.queue_posts(settlement.follow_ups);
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
            InputKind::Live { sub, values, .. } => {
                let Some(Want::Live(session)) = self.running_by_sub.get(&sub).cloned() else {
                    return Applied::default();
                };
                match self.store.sessions.apply_live(&session, values) {
                    Ok(changed) => applied.dirty = changed,
                    // A delta is lost for good: a fresh reader re-hydrates from the start.
                    Err(Gap) => self.restart_live(&session),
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
                let settlement = self.writes.posted(write, result, &self.store, now);
                applied.settled = settlement.settled;
                self.queue_posts(settlement.follow_ups);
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
            | InputKind::LaunchDefaults { .. }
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
            InputKind::LaunchDefaults { epoch, defaults } if current == Some(epoch) => {
                self.store.home.launch_defaults = Some(defaults);
            }
            InputKind::HostAliases { epoch, aliases } if current == Some(epoch) => {
                self.store.home.host_aliases = aliases;
            }
            _ => return false,
        }
        true
    }

    pub fn tick(&mut self, now: Instant) {
        let posts = self.writes.tick(now);
        self.queue_posts(posts);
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
            | WriteKind::Fork { .. }
            | WriteKind::Launch(_)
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

    pub fn answer(
        &mut self,
        target: SessionTarget,
        approval: ApprovalId,
        decision: Decision,
    ) -> Result<WriteId, AnswerRefused> {
        let kind = crate::sessions::answer(&self.store, &self.writes, &target, approval, decision)?;
        Ok(self.open(target, kind))
    }

    /// Later ones still wait.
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

    pub fn fork_point(
        &self,
        target: &SessionTarget,
        item: &ItemKey,
    ) -> Result<ForkPoint, ForkRefused> {
        crate::sessions::fork_point(&self.store, target, item, self.me_id(), wall_clock_ms())
    }

    /// Returns the new session, which shows the text as pending until its row arrives.
    pub fn fork(
        &mut self,
        source: &SessionTarget,
        draft: &ForkDraft,
    ) -> Result<SessionTarget, ForkRefused> {
        let (target, kind) =
            crate::sessions::fork_write(&self.store, source, draft, self.me_id(), wall_clock_ms())?;
        self.open(target.clone(), kind);
        Ok(target)
    }

    /// Where the TUI runs, for the defaults of a launch.
    pub fn set_here(&mut self, here: Here) {
        self.here = here;
    }

    /// `None` while the hosts and the defaults load.
    pub fn launch_plan(&self, draft: &LaunchDraft) -> Option<LaunchPlan> {
        launch::resolve_launch(
            &self.store,
            &self.here,
            draft,
            self.me_id(),
            wall_clock_ms(),
        )
    }

    pub fn launch_commands(&self, plan: &LaunchPlan, typed: &str) -> Vec<SlashCommand> {
        launch::slash_commands(&self.store, plan, typed)
    }

    /// Returns the new session, which shows the prompt as pending until its row arrives.
    pub fn launch(&mut self, draft: &LaunchDraft) -> Result<SessionTarget, LaunchRefused> {
        let (target, kind) = launch::launch_write(
            &self.store,
            &self.here,
            draft,
            self.me_id(),
            wall_clock_ms(),
        )?;
        self.open(target.clone(), kind);
        Ok(target)
    }

    /// The user's own drafts, the latest first; `None` while the tasks load.
    pub fn drafts(&self) -> Option<Vec<Task>> {
        let tasks = self.store.home.tasks.as_ref()?;
        let user = self.me_id()?;
        tasks
            .health
            .loaded
            .then(|| crate::board::own_drafts(tasks.table.rows(), user))
    }

    /// Posts the unresolved write that creates `session` again. `false` when there is none.
    pub fn create_again(&mut self, session: &SessionId) -> bool {
        let post = self.writes.post_again(session);
        let posted = post.is_some();
        self.queue_posts(post.into_iter().collect());
        posted
    }

    pub fn remove_queued(
        &mut self,
        target: SessionTarget,
        queued: &QueuedMessageId,
    ) -> Result<WriteId, QueuedRefused> {
        let kind = crate::sessions::take_queued(&self.store, &self.writes, &target, queued)
            .map(|queued| WriteKind::RemoveQueued { queued })?;
        Ok(self.open(target, kind))
    }

    /// Interrupts the turn if the agent works.
    pub fn send_queued_now(
        &mut self,
        target: SessionTarget,
        queued: &QueuedMessageId,
    ) -> Result<WriteId, QueuedRefused> {
        let kind = crate::sessions::take_queued(&self.store, &self.writes, &target, queued)
            .map(|queued| WriteKind::SendQueuedNow { queued })?;
        Ok(self.open(target, kind))
    }

    pub fn edit_queued(
        &mut self,
        target: SessionTarget,
        queued: &QueuedMessageId,
        text: String,
    ) -> Result<WriteId, QueuedRefused> {
        if text.trim().is_empty() {
            return Err(QueuedRefused::Empty);
        }
        let queued = crate::sessions::take_queued(&self.store, &self.writes, &target, queued)?;
        Ok(self.open(target, WriteKind::EditQueued { queued, text }))
    }

    pub fn update_session(&mut self, target: SessionTarget, patch: SessionPatch) -> WriteId {
        self.open(target, WriteKind::UpdateSession { patch })
    }

    /// The core builds the anchor on the version the user saw.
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
                self.store.home.launch_defaults = None;
                self.rebuild_home_list();
                self.rebuild_review();
                self.outbox.push(Cmd(CmdKind::FetchMe { epoch }));
                self.outbox.push(Cmd(CmdKind::FetchMembers { epoch }));
                self.outbox.push(Cmd(CmdKind::FetchHostAliases { epoch }));
                self.outbox
                    .push(Cmd(CmdKind::FetchLaunchDefaults { epoch }));
                let posts = self.writes.resume_after_sign_in();
                self.queue_posts(posts);
            }
        }
    }

    fn open(&mut self, target: SessionTarget, kind: WriteKind) -> WriteId {
        let (write, post) = self.writes.open(target, kind);
        self.outbox.push(Cmd(CmdKind::Post(post)));
        write
    }

    fn open_artifact_write(&mut self, target: ArtifactTarget, kind: ArtifactWrite) -> WriteId {
        let (write, post) = self.writes.open_artifact(target, kind);
        self.outbox.push(Cmd(CmdKind::Post(post)));
        self.rebuild_review();
        write
    }

    pub fn members(&self) -> Option<&[Member]> {
        self.store.home.members.as_deref()
    }

    pub fn user_id(&self) -> Option<&str> {
        self.me_id()
    }

    pub(crate) fn me_id(&self) -> Option<&str> {
        self.me.as_ref().map(|me| me.id.as_str())
    }

    pub(crate) fn review_access(&self, artifact: &ArtifactId) -> ReviewAccess {
        self.store.artifacts.row(artifact).map_or(
            ReviewAccess {
                comment: false,
                resolve: false,
            },
            |(_, row)| crate::artifacts::owner_access(row, self.me_id()),
        )
    }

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

    fn queue_posts(&mut self, posts: Vec<Post>) {
        self.outbox
            .extend(posts.into_iter().map(|post| Cmd(CmdKind::Post(post))));
    }

    fn rebuild_review(&mut self) {
        let artifacts = match &self.focus {
            Focus::Task { artifacts, .. } | Focus::Session { artifacts, .. } => artifacts,
            Focus::Home(_) | Focus::Launch(_) => return,
        };
        let members = self.store.home.members.as_deref().unwrap_or_default();
        self.store
            .artifacts
            .rebuild_review(artifacts, &self.writes, self.me.as_ref(), members);
    }

    /// The web asks only for Claude Code.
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

    fn restart_live(&mut self, session: &SessionId) {
        let want = Want::Live(session.clone());
        if let Some(sub) = self.running.remove(&want) {
            self.running_by_sub.remove(&sub);
            self.outbox.push(Cmd(CmdKind::Stop { sub }));
            self.store.close(&want);
        }
        self.reconcile();
    }

    /// Home's shapes stay warm once they run.
    fn wanted(&self) -> Vec<Want> {
        let (mut wants, artifacts) = match &self.focus {
            Focus::Home(_) => (crate::home::wanted_for_home(), None),
            Focus::Launch(into) => (crate::sessions::launch::wanted(into), None),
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

    /// Idempotent: a second run queues nothing.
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
