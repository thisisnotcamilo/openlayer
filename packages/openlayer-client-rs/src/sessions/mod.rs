//! Sessions the daemon runs, followed and driven from the client (ADR-33).
//!
//! One `SessionFollow` per open session hides four shapes, the transcript fold, the live
//! text stream, and which shape confirms which write. Callers see a `Transcript` on a
//! `watch` channel and writes that return once the change has synced.

pub mod fork;
mod home;
pub use home::AutoAdvanceShape;
pub mod launch;
mod live;
mod transcript;

use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::watch;

use crate::api::{ApiClient, ApprovalDecision, ContinueIntent, ContinueOutcome};
use crate::domain::{
    Approval, ApprovalId, Artifact, ConversationEvent, PermissionsMode, QueuedMessage,
    QueuedMessageId, Session, SessionId, TaskId, TxId,
};
use crate::sync::{ShapeHandle, Snapshot, SyncClient, SyncStatus};
use crate::{Error, Result};

pub use live::{LiveBlock, LiveBlockKind, LiveText};
pub use transcript::{
    ArtifactChange, ArtifactGroups, ArtifactRef, FoldInput, ToolCall, ToolOutcome, Transcript,
    TranscriptItem, artifact_groups, fold,
};

/// How long a write waits for its txid to arrive on the confirming shape.
pub const CONFIRM_TIMEOUT: Duration = Duration::from_secs(10);

/// What happened to text sent with `SessionFollow::send`, after it synced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Sent {
    /// Behind the running turn; it shows in `Transcript::queued`.
    Queued,
    /// The session resumed with it; it shows as a user item.
    Continued,
    /// The server refused it, with its reason.
    Rejected(String),
}

#[derive(Clone)]
pub struct SessionsClient {
    sync: SyncClient,
    api: ApiClient,
}

impl SessionsClient {
    pub fn new(sync: SyncClient, api: ApiClient) -> Self {
        Self { sync, api }
    }

    /// A task's sessions, for the picker. Must be called inside a tokio runtime.
    pub fn list(&self, task: TaskId) -> ShapeHandle<Session> {
        self.sync.sessions(task)
    }

    /// Starts following one session. `artifacts` is the task's artifacts snapshot the shell
    /// already follows, so tool calls can link to artifacts without a second subscription.
    /// `task`, when the caller knows it, starts the sessions shape that writes confirm on at
    /// once; otherwise it starts when the first artifact names the task, which never happens on
    /// a task without artifacts. Must be called inside a tokio runtime; following stops when the
    /// handle and every transcript receiver are dropped.
    pub fn follow(
        &self,
        session: SessionId,
        task: Option<TaskId>,
        artifacts: watch::Receiver<Arc<Snapshot<Artifact>>>,
    ) -> SessionFollow {
        let events = self.sync.events(session.clone());
        let queued = self.sync.queued_messages(session.clone());
        let approvals = self.sync.approvals(session.clone());
        let (transcript_tx, transcript) = watch::channel(Arc::new(Transcript::default()));
        let (status_tx, status) = watch::channel(SyncStatus::Connecting);
        let task_sessions = task.map(|task| self.sync.sessions(task));
        let (sessions_tx, sessions) = watch::channel(None);
        let (live_tx, live_slot) = watch::channel(None);
        let inputs = Inputs {
            session: session.clone(),
            followed_at: Instant::now(),
            events: events.snapshot(),
            queued: queued.snapshot(),
            approvals: approvals.snapshot(),
            artifacts,
            sessions: task_sessions.as_ref().map(ShapeHandle::snapshot),
            live_slot,
            live: None,
            statuses: [events.status(), queued.status(), approvals.status()],
            sessions_status: task_sessions.as_ref().map(ShapeHandle::status),
        };
        if let Some(handle) = task_sessions {
            sessions_tx.send_replace(Some(Arc::new(handle)));
        }
        tokio::spawn(fold_until_closed(
            self.sync.clone(),
            inputs,
            transcript_tx,
            status_tx,
            sessions_tx,
        ));
        SessionFollow {
            session,
            transcript,
            status,
            shapes: Arc::new(Shapes {
                events,
                queued,
                approvals,
                sessions,
            }),
            sync: self.sync.clone(),
            api: self.api.clone(),
            live: Arc::new(live_tx),
        }
    }
}

/// The shapes one follow holds; writes await their txids on these, not on new subscriptions.
struct Shapes {
    events: ShapeHandle<ConversationEvent>,
    queued: ShapeHandle<QueuedMessage>,
    approvals: ShapeHandle<Approval>,
    /// `None` until the task id is known, see `fold_until_closed`.
    sessions: watch::Receiver<Option<Arc<ShapeHandle<Session>>>>,
}

type LiveSlot = Option<watch::Receiver<Arc<LiveText>>>;

/// Everything the fold task watches.
struct Inputs {
    session: SessionId,
    followed_at: Instant,
    events: watch::Receiver<Arc<Snapshot<ConversationEvent>>>,
    queued: watch::Receiver<Arc<Snapshot<QueuedMessage>>>,
    approvals: watch::Receiver<Arc<Snapshot<Approval>>>,
    artifacts: watch::Receiver<Arc<Snapshot<Artifact>>>,
    sessions: Option<watch::Receiver<Arc<Snapshot<Session>>>>,
    live_slot: watch::Receiver<LiveSlot>,
    live: LiveSlot,
    statuses: [watch::Receiver<SyncStatus>; 3],
    sessions_status: Option<watch::Receiver<SyncStatus>>,
}

/// The input values one fold read, compared by pointer to skip folds that would change nothing.
struct Sources {
    events: Arc<Snapshot<ConversationEvent>>,
    queued: Arc<Snapshot<QueuedMessage>>,
    approvals: Arc<Snapshot<Approval>>,
    artifacts: Arc<Snapshot<Artifact>>,
    sessions: Option<Arc<Snapshot<Session>>>,
    live: Option<Arc<LiveText>>,
    synced: bool,
}

impl Sources {
    fn read(inputs: &mut Inputs, synced: bool) -> Self {
        Self {
            events: inputs.events.borrow_and_update().clone(),
            queued: inputs.queued.borrow_and_update().clone(),
            approvals: inputs.approvals.borrow_and_update().clone(),
            artifacts: inputs.artifacts.borrow_and_update().clone(),
            sessions: inputs
                .sessions
                .as_mut()
                .map(|rx| rx.borrow_and_update().clone()),
            live: inputs
                .live
                .as_mut()
                .map(|rx| rx.borrow_and_update().clone()),
            synced,
        }
    }

    fn same_as(&self, other: &Self) -> bool {
        fn same<T>(a: Option<&Arc<T>>, b: Option<&Arc<T>>) -> bool {
            match (a, b) {
                (Some(a), Some(b)) => Arc::ptr_eq(a, b),
                (None, None) => true,
                _ => false,
            }
        }
        Arc::ptr_eq(&self.events, &other.events)
            && Arc::ptr_eq(&self.queued, &other.queued)
            && Arc::ptr_eq(&self.approvals, &other.approvals)
            && Arc::ptr_eq(&self.artifacts, &other.artifacts)
            && same(self.sessions.as_ref(), other.sessions.as_ref())
            && same(self.live.as_ref(), other.live.as_ref())
            && self.synced == other.synced
    }

    fn fold(&self, session: &SessionId, followed_at: Instant, revision: u64) -> Transcript {
        let row = self
            .sessions
            .as_ref()
            .and_then(|snapshot| snapshot.rows.iter().find(|row| &row.id == session));
        let mut transcript = fold(
            FoldInput {
                session: row,
                events: &self.events.rows,
                queued: &self.queued.rows,
                approvals: &self.approvals.rows,
                artifacts: &self.artifacts.rows,
                live: self.live.as_deref(),
            },
            revision,
        );
        transcript.synced = self.synced;
        transcript.followed_at = Some(followed_at);
        transcript
    }
}

/// At most one fold per frame: a token stream or a catch-up burst lands as one publish
/// (S10 section 4), and the first change after a quiet spell folds at once.
const FOLD_INTERVAL: Duration = Duration::from_millis(16);

async fn fold_until_closed(
    sync: SyncClient,
    mut inputs: Inputs,
    transcript_tx: watch::Sender<Arc<Transcript>>,
    status_tx: watch::Sender<SyncStatus>,
    sessions_tx: watch::Sender<Option<Arc<ShapeHandle<Session>>>>,
) {
    let mut revision = 0;
    let mut last = Sources::read(&mut inputs, false);
    loop {
        // No row of the session's own shapes carries its task id, and the sessions shape is
        // per task (ADR-36). The artifacts snapshot is the task's, and launch writes task.md
        // in the same transaction as the session, so its first row names the task.
        if inputs.sessions.is_none()
            && let Some(task) = inputs
                .artifacts
                .borrow()
                .rows
                .iter()
                .find_map(|artifact| artifact.task_id.clone())
        {
            let handle = sync.sessions(task);
            inputs.sessions = Some(handle.snapshot());
            inputs.sessions_status = Some(handle.status());
            sessions_tx.send_replace(Some(Arc::new(handle)));
        }
        if inputs.live_slot.has_changed().unwrap_or(false) {
            inputs.live = inputs.live_slot.borrow_and_update().clone();
        }
        let worst = inputs
            .statuses
            .iter_mut()
            .chain(inputs.sessions_status.as_mut())
            .map(|rx| rx.borrow_and_update().clone())
            .max_by_key(severity)
            .unwrap_or(SyncStatus::Connecting);
        let synced = worst == SyncStatus::Live;
        status_tx.send_if_modified(|current| {
            let changed = *current != worst;
            *current = worst;
            changed
        });
        let current = Sources::read(&mut inputs, synced);
        if !current.same_as(&last) {
            revision += 1;
            transcript_tx.send_replace(Arc::new(current.fold(
                &inputs.session,
                inputs.followed_at,
                revision,
            )));
            last = current;
            tokio::select! {
                () = tokio::time::sleep(FOLD_INTERVAL) => {},
                () = transcript_tx.closed() => return,
            }
        }
        let [events_status, queued_status, approvals_status] = &mut inputs.statuses;
        tokio::select! {
            () = transcript_tx.closed() => return,
            () = changed(&mut inputs.events) => {},
            () = changed(&mut inputs.queued) => {},
            () = changed(&mut inputs.approvals) => {},
            () = changed(&mut inputs.artifacts) => {},
            () = changed_opt(inputs.sessions.as_mut()) => {},
            // This arm marks the change seen, so the reader must be taken here, not at the top.
            () = changed(&mut inputs.live_slot) => {
                inputs.live = inputs.live_slot.borrow_and_update().clone();
            }
            () = changed_opt(inputs.live.as_mut()) => {},
            () = changed(events_status) => {},
            () = changed(queued_status) => {},
            () = changed(approvals_status) => {},
            () = changed_opt(inputs.sessions_status.as_mut()) => {},
        }
    }
}

/// Higher is worse, for `SessionFollow::status`.
fn severity(status: &SyncStatus) -> u8 {
    match status {
        SyncStatus::Live => 0,
        SyncStatus::Connecting => 1,
        SyncStatus::Resyncing => 2,
        SyncStatus::Failed(_) => 3,
        SyncStatus::SignedOut => 4,
    }
}

async fn changed<T>(rx: &mut watch::Receiver<T>) {
    // A stopped sender never changes again; its last value stays readable.
    if rx.changed().await.is_err() {
        std::future::pending::<()>().await;
    }
}

async fn changed_opt<T>(rx: Option<&mut watch::Receiver<T>>) {
    match rx {
        Some(rx) => changed(rx).await,
        None => std::future::pending().await,
    }
}

/// One followed session. Cheap to clone, so writes can run on spawned tasks.
#[derive(Clone)]
pub struct SessionFollow {
    session: SessionId,
    transcript: watch::Receiver<Arc<Transcript>>,
    status: watch::Receiver<SyncStatus>,
    shapes: Arc<Shapes>,
    sync: SyncClient,
    api: ApiClient,
    live: Arc<watch::Sender<LiveSlot>>,
}

impl SessionFollow {
    pub fn session(&self) -> &SessionId {
        &self.session
    }

    /// The folded transcript, republished after every shape change and live-text update,
    /// without cloning rows that did not change (S10 section 4).
    pub fn transcript(&self) -> watch::Receiver<Arc<Transcript>> {
        self.transcript.clone()
    }

    /// The worst status among the followed shapes.
    pub fn status(&self) -> watch::Receiver<SyncStatus> {
        self.status.clone()
    }

    /// Starts reading the durable stream for in-progress text (ADR-37, stage two) once the
    /// session's shapes are up to date. The transcript stays correct without it, and after it
    /// expires or fails.
    pub fn follow_live_text(&self) {
        let (origin, credential) = self.sync.stream_endpoint();
        let api = self.api.clone();
        let session = self.session.clone();
        let live = self.live.clone();
        let mut status = self.status.clone();
        // Hydrating the stream while the events shape loads halves the bandwidth of both, and
        // a large session then takes twice as long to show (ADR-44 criterion 1).
        tokio::spawn(async move {
            if status.wait_for(|s| *s == SyncStatus::Live).await.is_err() {
                return;
            }
            let hydrate = {
                let session = session.clone();
                async move { api.hydrate_session_stream(&session).await }
            };
            // Replacing the slot drops an earlier reader's receiver, which stops it.
            live.send_replace(Some(live::follow_live_text(
                origin, credential, session, hydrate,
            )));
        });
    }

    /// Sends text to the session and returns once it has synced: `Queued` on the
    /// queued-messages shape, `Continued` on the events shape, or on the sessions shape for
    /// `InterruptAndSend`.
    pub async fn send(&self, text: &str, intent: ContinueIntent) -> Result<Sent> {
        match self
            .api
            .continue_session(&self.session, intent, text)
            .await?
        {
            ContinueOutcome::Queued(txid) => {
                self.shapes.queued.await_txid(txid, CONFIRM_TIMEOUT).await?;
                Ok(Sent::Queued)
            }
            // `interrupt_and_send` on a working session writes a queued row and the session
            // status, no event, so only the sessions shape is sure to see it (S8 section 3).
            ContinueOutcome::Continued(txid) if intent == ContinueIntent::InterruptAndSend => {
                self.confirm_on_sessions(txid).await?;
                Ok(Sent::Continued)
            }
            ContinueOutcome::Continued(txid) => {
                self.shapes.events.await_txid(txid, CONFIRM_TIMEOUT).await?;
                Ok(Sent::Continued)
            }
            ContinueOutcome::Rejected(reason) => Ok(Sent::Rejected(reason)),
        }
    }

    pub async fn interrupt(&self) -> Result<()> {
        let txid = self.api.interrupt_session(&self.session).await?;
        self.confirm_on_sessions(txid).await
    }

    /// Returns once the sessions shape shows the new mode.
    pub async fn set_permissions_mode(&self, mode: PermissionsMode) -> Result<()> {
        let txid = self.api.set_permissions_mode(&self.session, mode).await?;
        self.confirm_on_sessions(txid).await
    }

    /// See `ApiClient::set_session_model`.
    pub async fn set_model(
        &self,
        model: &str,
        effort: Option<Option<&str>>,
        fast_mode: Option<bool>,
    ) -> Result<()> {
        let txid = self
            .api
            .set_session_model(&self.session, model, effort, fast_mode)
            .await?;
        self.confirm_on_sessions(txid).await
    }

    pub async fn edit_queued(&self, message: &QueuedMessageId, text: &str) -> Result<()> {
        let txid = self
            .api
            .update_queued_message(&self.session, message, text)
            .await?;
        self.shapes.queued.await_txid(txid, CONFIRM_TIMEOUT).await
    }

    pub async fn remove_queued(&self, message: &QueuedMessageId) -> Result<()> {
        let txid = self
            .api
            .delete_queued_message(&self.session, message)
            .await?;
        self.shapes.queued.await_txid(txid, CONFIRM_TIMEOUT).await
    }

    pub async fn send_queued_now(&self, message: &QueuedMessageId) -> Result<()> {
        let txid = self
            .api
            .send_queued_message_now(&self.session, message)
            .await?;
        tokio::try_join!(
            self.shapes.queued.await_txid(txid, CONFIRM_TIMEOUT),
            self.confirm_on_sessions(txid),
        )?;
        Ok(())
    }

    pub async fn answer(&self, approval: &ApprovalId, decision: ApprovalDecision) -> Result<()> {
        let txid = self.api.resolve_approval(approval, decision).await?;
        self.shapes
            .approvals
            .await_txid(txid, CONFIRM_TIMEOUT)
            .await
    }

    /// Waits for the sessions shape too, since it starts only once the task id is known; the
    /// whole wait shares one `CONFIRM_TIMEOUT`.
    async fn confirm_on_sessions(&self, txid: TxId) -> Result<()> {
        let mut slot = self.shapes.sessions.clone();
        let confirmed = async {
            let handle = slot
                .wait_for(Option::is_some)
                .await
                .map_err(|_| Error::Sync("the session follower stopped".into()))?
                .clone();
            match handle {
                Some(handle) => handle.await_txid(txid, CONFIRM_TIMEOUT).await,
                None => Err(Error::Sync("the session follower stopped".into())),
            }
        };
        tokio::time::timeout(CONFIRM_TIMEOUT, confirmed)
            .await
            .unwrap_or(Err(Error::TxIdTimeout(CONFIRM_TIMEOUT)))
    }
}

#[cfg(test)]
mod tests;
