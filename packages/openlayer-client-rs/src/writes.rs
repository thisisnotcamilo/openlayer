//! A repost sends the same request, never a new one: `sessions.v2.continue` is idempotent per
//! message id (ADR 0011), and `approvals.resolve` succeeds on a resolved approval. An interrupt
//! carries no id the server could match a repeat against, so it is never reposted.

#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::api::{
    ContinueIntent, ContinueOutcome, ContinueRequest, CreateCommentRequest, ResolveCommentsRequest,
    ResolveRequest,
};
use crate::artifacts::PendingComment;
use crate::domain::{
    ApprovalId, ApprovalStatus, ArtifactId, CommentId, Decision, QueuedMessageId,
    QueuedMessageStatus, Session, SessionId, TaskId, TxId,
};
use crate::error::{ApiError, ErrorCode};
use crate::sessions::SessionPatch;
use crate::store::Store;
use crate::sync::Route;

/// After this long without confirmation an accepted write shows as unconfirmed. It is not a
/// failure: the server committed it, and it still confirms when its row arrives.
pub(crate) const CONFIRM_SLOW: Duration = Duration::from_secs(10);
pub(crate) const SETTLED_KEPT_FOR: Duration = Duration::from_secs(30);
pub(crate) const POST_RETRIES: u32 = 3;
const RETRY_FIRST_DELAY: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WriteId(u64);

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SessionTarget {
    pub task: TaskId,
    pub session: SessionId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    /// What the web's send button does: a queue while the agent runs, a send otherwise.
    Send,
    /// A send where the web offers no queue.
    Queue,
    InterruptAndSend,
}

/// With an approval pending, the text denies the oldest one instead of sending.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Submitted {
    Sending(WriteId),
    DeniedApproval {
        write: WriteId,
        approval: ApprovalId,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubmitRefused {
    Empty,
    /// This status neither sends nor queues.
    CannotDeliver {
        text: String,
    },
    /// No prompt access (`computeSessionPermissions`, multiplayer window).
    NoPromptAccess {
        text: String,
    },
    NotLoaded {
        text: String,
    },
    /// The session's host is offline, so nothing would run it (the web disables the composer).
    HostOffline {
        text: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueuedRefused {
    /// Also when it is already being removed or sent.
    NotPending,
    Empty,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResendRefused {
    NotUnresolved,
    Submit(SubmitRefused),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnswerRefused {
    /// The store shows the approval answered or gone: no call, so no hang on a txid that
    /// never arrives.
    NotPending,
    AlreadyAnswering,
    NotLoaded,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Request {
    Continue(ContinueRequest),
    Resolve(ResolveRequest),
    Interrupt(SessionId),
    RemoveQueued {
        session: SessionId,
        queued: QueuedMessageId,
    },
    SendQueuedNow {
        session: SessionId,
        queued: QueuedMessageId,
    },
    EditQueued {
        session: SessionId,
        queued: QueuedMessageId,
        text: String,
    },
    UpdateSession {
        session: SessionId,
        patch: SessionPatch,
    },
    CreateComment(CreateCommentRequest),
    ResolveComments(ResolveCommentsRequest),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Posted {
    Continue(ContinueOutcome),
    Txid(TxId),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WriteKind {
    Send {
        request: ContinueRequest,
        origin: Origin,
    },
    Answer {
        approval: ApprovalId,
        decision: Decision,
        request: ResolveRequest,
    },
    Interrupt,
    RemoveQueued {
        queued: QueuedMessageId,
    },
    SendQueuedNow {
        queued: QueuedMessageId,
    },
    EditQueued {
        queued: QueuedMessageId,
        text: String,
    },
    /// A set is idempotent, so it is reposted.
    UpdateSession {
        patch: SessionPatch,
    },
}

/// Who composed a send. A refused composer send gives its text back to the composer; a refused
/// feedback send leaves the composer alone, because its text is the export, not a draft.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Origin {
    Composer,
    Feedback { artifact: ArtifactId },
}

impl WriteKind {
    /// A composer send of `text` with one fresh `UUIDv7`, used as both `messageId` and
    /// `eventId`: the daemon's drain inserts the event with the queued row's id, so one id
    /// carries a message from queued to delivered (ADR 0011).
    pub(crate) fn send(session: SessionId, text: String, delivery: Delivery) -> Self {
        Self::send_from(Origin::Composer, session, text, delivery)
    }

    pub(crate) fn feedback(
        artifact: ArtifactId,
        session: SessionId,
        text: String,
        delivery: Delivery,
    ) -> Self {
        Self::send_from(Origin::Feedback { artifact }, session, text, delivery)
    }

    fn send_from(origin: Origin, session: SessionId, text: String, delivery: Delivery) -> Self {
        let intent = match delivery {
            Delivery::Send => ContinueIntent::Send,
            Delivery::Queue => ContinueIntent::Queue,
            Delivery::InterruptAndSend => ContinueIntent::InterruptAndSend,
        };
        Self::Send {
            request: ContinueRequest {
                session,
                message_id: Uuid::now_v7(),
                text,
                intent,
            },
            origin,
        }
    }

    /// The TUI never sends permission suggestions, so an approve has no `setMode` one to drop.
    pub(crate) fn answer(
        approval: ApprovalId,
        decision: Decision,
        comment: Option<String>,
    ) -> Self {
        Self::Answer {
            request: ResolveRequest {
                approval: approval.clone(),
                decision,
                comment,
            },
            approval,
            decision,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Confirmation {
    /// A send: a row with its id in the queued or the events shape, or its txid on the route
    /// the outcome names. Row presence works before the post answers, across a refetch, and
    /// for an unresolved post whose outcome is unknown.
    Message {
        rows: [(Route, Uuid); 2],
        txid: Option<(Route, TxId)>,
    },
    /// A different decision means someone else answered first.
    ApprovalSettled {
        route: Route,
        session: SessionId,
        approval: ApprovalId,
        decision: Decision,
    },
    /// The transaction reached this shape (headers.txids or snapshot-end visibility). `None`
    /// until the post returns the txid.
    Txid { route: Route, txid: Option<TxId> },
    /// A send-now on a working session only flags the row, so it stays pending until the turn
    /// stops and the txid is the evidence (sendQueuedMessageNowAndAwaitSync).
    QueuedSettled {
        route: Route,
        session: SessionId,
        queued: QueuedMessageId,
        txid: Option<TxId>,
    },
    /// A queued edit: the queued row reads the edited text, or the txid reached the queued
    /// shape.
    QueuedEdited {
        route: Route,
        session: SessionId,
        queued: QueuedMessageId,
        text: String,
        txid: Option<TxId>,
    },
    /// A session update: the session row shows every patched field, or the txid reached the
    /// task's sessions shape.
    SessionPatched {
        route: Route,
        task: TaskId,
        session: SessionId,
        patch: SessionPatch,
        txid: Option<TxId>,
    },
    /// A comment: the row with its client-minted id is in the task's comments shape, or its
    /// txid reached that shape. Like a send, presence confirms an unresolved post too.
    CommentRow {
        route: Route,
        comment: CommentId,
        txid: Option<TxId>,
    },
    /// A resolve: every root reads resolved in the task's comments shape, or the txid reached
    /// it. A root resolved by someone else first also satisfies it, which is what was wanted.
    ThreadsResolved {
        route: Route,
        task: TaskId,
        roots: Vec<CommentId>,
        txid: Option<TxId>,
    },
}

pub(crate) fn confirmation(write: &Write, posted: Option<&Posted>) -> Confirmation {
    let txid = match posted {
        Some(Posted::Txid(txid)) => Some(*txid),
        Some(Posted::Continue(_)) | None => None,
    };
    let (target, kind) = match write {
        Write::Session { target, kind } => (target, kind),
        Write::Artifact { target, kind } => {
            let route = Route::TaskArtifactComments(target.task.clone());
            return match kind {
                ArtifactWrite::Comment { request, .. } => Confirmation::CommentRow {
                    route,
                    comment: request.id.clone(),
                    txid,
                },
                ArtifactWrite::Resolve { request } => Confirmation::ThreadsResolved {
                    route,
                    task: target.task.clone(),
                    roots: request.roots.clone(),
                    txid,
                },
            };
        }
    };
    match kind {
        WriteKind::Send { request, .. } => {
            let session = &request.session;
            let txid = match posted {
                Some(Posted::Continue(ContinueOutcome::Queued(txid))) => {
                    Some((Route::SessionQueued(session.clone()), *txid))
                }
                Some(Posted::Continue(ContinueOutcome::Continued(txid))) => {
                    Some((Route::SessionEvents(session.clone()), *txid))
                }
                Some(Posted::Continue(ContinueOutcome::Rejected { .. }) | Posted::Txid(_))
                | None => None,
            };
            Confirmation::Message {
                rows: [
                    (Route::SessionQueued(session.clone()), request.message_id),
                    (Route::SessionEvents(session.clone()), request.message_id),
                ],
                txid,
            }
        }
        WriteKind::Answer {
            approval, decision, ..
        } => Confirmation::ApprovalSettled {
            route: Route::SessionApprovals(target.session.clone()),
            session: target.session.clone(),
            approval: approval.clone(),
            decision: *decision,
        },
        WriteKind::RemoveQueued { queued } | WriteKind::SendQueuedNow { queued } => {
            Confirmation::QueuedSettled {
                route: Route::SessionQueued(target.session.clone()),
                session: target.session.clone(),
                queued: queued.clone(),
                txid,
            }
        }
        WriteKind::Interrupt => Confirmation::Txid {
            route: Route::TaskSessions(target.task.clone()),
            txid,
        },
        WriteKind::EditQueued { queued, text } => Confirmation::QueuedEdited {
            route: Route::SessionQueued(target.session.clone()),
            session: target.session.clone(),
            queued: queued.clone(),
            text: text.clone(),
            txid,
        },
        WriteKind::UpdateSession { patch } => Confirmation::SessionPatched {
            route: Route::TaskSessions(target.task.clone()),
            task: target.task.clone(),
            session: target.session.clone(),
            patch: patch.clone(),
            txid,
        },
    }
}

impl Confirmation {
    fn reads(&self, route: &Route) -> bool {
        match self {
            Self::Message { rows, txid } => {
                rows.iter().any(|(row_route, _)| row_route == route)
                    || txid.as_ref().is_some_and(|(tx_route, _)| tx_route == route)
            }
            Self::ApprovalSettled { route: read, .. }
            | Self::Txid { route: read, .. }
            | Self::QueuedSettled { route: read, .. }
            | Self::QueuedEdited { route: read, .. }
            | Self::SessionPatched { route: read, .. }
            | Self::CommentRow { route: read, .. }
            | Self::ThreadsResolved { route: read, .. } => read == route,
        }
    }

    fn holds(&self, evidence: &impl Evidence) -> Option<Outcome> {
        match self {
            Self::Message { rows, txid } => {
                let row = rows
                    .iter()
                    .any(|(route, id)| evidence.has_row(route, &id.hyphenated().to_string()));
                let tx = txid
                    .as_ref()
                    .is_some_and(|(route, txid)| evidence.has_txid(route, *txid));
                (row || tx).then_some(Outcome::Confirmed)
            }
            Self::ApprovalSettled {
                session,
                approval,
                decision,
                ..
            } => match evidence.approval_status(session, approval)? {
                ApprovalStatus::Pending => None,
                ApprovalStatus::Approved if *decision == Decision::Approve => {
                    Some(Outcome::Confirmed)
                }
                ApprovalStatus::Denied if *decision == Decision::Deny => Some(Outcome::Confirmed),
                ApprovalStatus::Approved | ApprovalStatus::Denied => {
                    Some(Outcome::AnsweredElsewhere)
                }
            },
            Self::Txid { route, txid } => txid
                .is_some_and(|txid| evidence.has_txid(route, txid))
                .then_some(Outcome::Confirmed),
            Self::QueuedSettled {
                route,
                session,
                queued,
                txid,
            } => {
                if txid.is_some_and(|txid| evidence.has_txid(route, txid)) {
                    return Some(Outcome::Confirmed);
                }
                (!evidence.queued_pending(session, queued)?).then_some(Outcome::Confirmed)
            }
            Self::QueuedEdited {
                route,
                session,
                queued,
                text,
                txid,
            } => (txid.is_some_and(|txid| evidence.has_txid(route, txid))
                || evidence.queued_text(session, queued) == Some(text.as_str()))
            .then_some(Outcome::Confirmed),
            Self::SessionPatched {
                route,
                task,
                session,
                patch,
                txid,
            } => (txid.is_some_and(|txid| evidence.has_txid(route, txid))
                || evidence
                    .session_row(task, session)
                    .is_some_and(|row| patch.shown_by(row)))
            .then_some(Outcome::Confirmed),
            Self::CommentRow {
                route,
                comment,
                txid,
            } => (evidence.has_row(route, comment.as_str())
                || txid.is_some_and(|txid| evidence.has_txid(route, txid)))
            .then_some(Outcome::Confirmed),
            Self::ThreadsResolved {
                route,
                task,
                roots,
                txid,
            } => {
                if txid.is_some_and(|txid| evidence.has_txid(route, txid)) {
                    return Some(Outcome::Confirmed);
                }
                let mut states = roots.iter().map(|root| evidence.root(task, root));
                states
                    .try_fold(true, |all, state| Some(all && state?.settles_resolve()))?
                    .then_some(Outcome::Confirmed)
            }
        }
    }
}

pub(crate) trait Evidence {
    fn has_row(&self, route: &Route, key: &str) -> bool;
    fn has_txid(&self, route: &Route, txid: TxId) -> bool;
    fn approval_status(&self, session: &SessionId, approval: &ApprovalId)
    -> Option<ApprovalStatus>;
    /// Whether the queued row is still pending; `false` once it is delivered or gone, `None`
    /// while the session's queued messages are not loaded.
    fn queued_pending(&self, session: &SessionId, queued: &str) -> Option<bool>;
    fn queued_text(&self, session: &SessionId, queued: &str) -> Option<&str>;
    fn session_row(&self, task: &TaskId, session: &SessionId) -> Option<&Session>;
    /// Where a thread root stands on the task's comments shape. `None` only while that shape
    /// has not loaded: a root missing from a loaded shape is [`RootState::Gone`], never `None`,
    /// so a resolve never waits on a root that cannot come back.
    fn root(&self, task: &TaskId, root: &CommentId) -> Option<RootState>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RootState {
    Open,
    Resolved,
    /// Deleted, or left the shape.
    Gone,
}

impl RootState {
    pub(crate) fn settles_resolve(self) -> bool {
        match self {
            Self::Resolved | Self::Gone => true,
            Self::Open => false,
        }
    }
}

impl Evidence for Store {
    fn has_row(&self, route: &Route, key: &str) -> bool {
        Store::has_row(self, route, key)
    }

    fn has_txid(&self, route: &Route, txid: TxId) -> bool {
        Store::has_txid(self, route, txid)
    }

    fn approval_status(
        &self,
        session: &SessionId,
        approval: &ApprovalId,
    ) -> Option<ApprovalStatus> {
        let approvals = self.sessions.followed(session)?.approvals.as_ref()?;
        approvals.table.get(approval.as_str()).map(|row| row.status)
    }

    fn root(&self, task: &TaskId, root: &CommentId) -> Option<RootState> {
        let comments = self.artifacts.comments(task)?;
        comments
            .health
            .loaded
            .then(|| match comments.table.get(root.as_str()) {
                None => RootState::Gone,
                Some(row) if row.is_deleted => RootState::Gone,
                Some(row) if row.resolved => RootState::Resolved,
                Some(_) => RootState::Open,
            })
    }

    fn queued_text(&self, session: &SessionId, queued: &str) -> Option<&str> {
        let rows = self.sessions.followed(session)?.queued.as_ref()?;
        rows.table.get(queued).map(|row| row.content.as_str())
    }

    fn session_row(&self, task: &TaskId, session: &SessionId) -> Option<&Session> {
        self.home.session(task, session)
    }

    fn queued_pending(&self, session: &SessionId, queued: &str) -> Option<bool> {
        let rows = self.sessions.followed(session)?.queued.as_ref()?;
        rows.health.loaded.then(|| {
            rows.table
                .get(queued)
                .is_some_and(|row| row.status == QueuedMessageStatus::Pending)
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Confirmed,
    AnsweredElsewhere,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum State {
    Posting,
    RetryAt {
        at: Instant,
    },
    /// A 401: nothing committed.
    WaitingForSignIn,
    Accepted {
        since: Instant,
    },
    /// Committed and late. Not a failure; still confirms.
    Unconfirmed,
    Confirmed {
        at: Instant,
    },
    Refused {
        at: Instant,
        why: Refusal,
    },
    AnsweredElsewhere {
        at: Instant,
    },
    /// Retries ran out and the outcome is still unknown. Still watching for its rows, which
    /// confirm it. The text stays visible on the pending row.
    Unresolved {
        since: Instant,
        cause: ApiError,
    },
}

impl State {
    fn settled_at(&self) -> Option<Instant> {
        match self {
            Self::Confirmed { at } | Self::Refused { at, .. } | Self::AnsweredElsewhere { at } => {
                Some(*at)
            }
            Self::Posting
            | Self::RetryAt { .. }
            | Self::WaitingForSignIn
            | Self::Accepted { .. }
            | Self::Unconfirmed
            | Self::Unresolved { .. } => None,
        }
    }

    fn overlays(&self) -> bool {
        match self {
            Self::Posting
            | Self::RetryAt { .. }
            | Self::WaitingForSignIn
            | Self::Accepted { .. }
            | Self::Unconfirmed
            | Self::Unresolved { .. } => true,
            Self::Confirmed { .. } | Self::Refused { .. } | Self::AnsweredElsewhere { .. } => false,
        }
    }

    fn outcome_unknown(&self) -> bool {
        matches!(
            self,
            Self::Posting | Self::RetryAt { .. } | Self::WaitingForSignIn | Self::Unresolved { .. }
        )
    }

    /// `None` once confirmed, because the saved row replaces it.
    fn status(&self) -> Option<WriteStatus> {
        Some(match self {
            Self::Posting | Self::RetryAt { .. } => WriteStatus::Posting,
            Self::WaitingForSignIn => WriteStatus::WaitingForSignIn,
            Self::Accepted { .. } => WriteStatus::Accepted,
            Self::Unconfirmed => WriteStatus::Unconfirmed,
            Self::Confirmed { .. } => return None,
            Self::Refused { .. } => WriteStatus::Refused,
            Self::AnsweredElsewhere { .. } => WriteStatus::AnsweredElsewhere,
            Self::Unresolved { .. } => WriteStatus::Unresolved,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    Rejected { reason: String },
    Api(ApiError),
}

/// One write: what it targets and what it does, paired so a session write cannot name an
/// artifact and a comment cannot name a session. Two closed enums, one per journey; each is
/// matched exhaustively wherever a write is posted, confirmed, retried, or refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Write {
    Session {
        target: SessionTarget,
        kind: WriteKind,
    },
    Artifact {
        target: ArtifactTarget,
        kind: ArtifactWrite,
    },
}

/// Comments need no session: the task screen comments too.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ArtifactTarget {
    pub task: TaskId,
    pub artifact: ArtifactId,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ArtifactWrite {
    Comment { request: CreateCommentRequest },
    Resolve { request: ResolveCommentsRequest },
}

/// A write the ledger opens when another is known to have committed. Send-and-resolve is a
/// send with this follow-up: the threads are resolved only after the server accepted the
/// message, and exactly once, because `Entry::then` is taken, never cloned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FollowUp {
    pub(crate) target: ArtifactTarget,
    pub(crate) kind: ArtifactWrite,
}

impl Write {
    fn request(&self) -> Request {
        match self {
            Self::Session { target, kind } => match kind {
                WriteKind::Send { request, .. } => Request::Continue(request.clone()),
                WriteKind::Answer { request, .. } => Request::Resolve(request.clone()),
                WriteKind::Interrupt => Request::Interrupt(target.session.clone()),
                WriteKind::RemoveQueued { queued } => Request::RemoveQueued {
                    session: target.session.clone(),
                    queued: queued.clone(),
                },
                WriteKind::SendQueuedNow { queued } => Request::SendQueuedNow {
                    session: target.session.clone(),
                    queued: queued.clone(),
                },
                WriteKind::EditQueued { queued, text } => Request::EditQueued {
                    session: target.session.clone(),
                    queued: queued.clone(),
                    text: text.clone(),
                },
                WriteKind::UpdateSession { patch } => Request::UpdateSession {
                    session: target.session.clone(),
                    patch: patch.clone(),
                },
            },
            Self::Artifact { kind, .. } => match kind {
                ArtifactWrite::Comment { request, .. } => Request::CreateComment(request.clone()),
                ArtifactWrite::Resolve { request } => Request::ResolveComments(request.clone()),
            },
        }
    }

    fn text(&self) -> Option<&str> {
        match self {
            Self::Session {
                kind: WriteKind::Send { request, .. },
                ..
            } => Some(&request.text),
            Self::Session {
                kind:
                    WriteKind::Answer { .. }
                    | WriteKind::Interrupt
                    | WriteKind::RemoveQueued { .. }
                    | WriteKind::SendQueuedNow { .. }
                    | WriteKind::EditQueued { .. }
                    | WriteKind::UpdateSession { .. },
                ..
            }
            | Self::Artifact { .. } => None,
        }
    }

    fn has_pending_row(&self) -> bool {
        match self {
            Self::Session { kind, .. } => match kind {
                WriteKind::Send { .. } | WriteKind::Answer { .. } | WriteKind::Interrupt => true,
                WriteKind::RemoveQueued { .. }
                | WriteKind::SendQueuedNow { .. }
                | WriteKind::EditQueued { .. }
                | WriteKind::UpdateSession { .. } => false,
            },
            Self::Artifact { .. } => false,
        }
    }

    /// Hidden at once, as the web removes it.
    fn queued(&self) -> Option<&str> {
        match self {
            Self::Session {
                kind: WriteKind::RemoveQueued { queued } | WriteKind::SendQueuedNow { queued },
                ..
            } => Some(queued),
            Self::Session {
                kind:
                    WriteKind::Send { .. }
                    | WriteKind::Answer { .. }
                    | WriteKind::Interrupt
                    | WriteKind::EditQueued { .. }
                    | WriteKind::UpdateSession { .. },
                ..
            }
            | Self::Artifact { .. } => None,
        }
    }

    fn retryable(&self) -> bool {
        match self {
            Self::Session { kind, .. } => match kind {
                WriteKind::Send { .. }
                | WriteKind::Answer { .. }
                | WriteKind::UpdateSession { .. } => true,
                // A repeat of a delete, send-now, or edit that committed is refused as not
                // found or already delivered, so the row is left to confirm it instead.
                WriteKind::Interrupt
                | WriteKind::RemoveQueued { .. }
                | WriteKind::SendQueuedNow { .. }
                | WriteKind::EditQueued { .. } => false,
            },
            // Neither can double: the server answers a repeated id with the first outcome, and a
            // repeated resolve finds the rows resolved.
            Self::Artifact { .. } => true,
        }
    }

    fn session(&self) -> Option<&SessionTarget> {
        match self {
            Self::Session { target, .. } => Some(target),
            Self::Artifact { .. } => None,
        }
    }

    fn answer(&self) -> Option<&ApprovalId> {
        match self {
            Self::Session {
                kind: WriteKind::Answer { approval, .. },
                ..
            } => Some(approval),
            _ => None,
        }
    }
}

#[derive(Debug)]
struct Entry {
    write: Write,
    confirm: Confirmation,
    state: State,
    retries: u32,
    /// Opened once this write is known committed.
    then: Option<FollowUp>,
}

impl Entry {
    fn request(&self) -> Request {
        self.write.request()
    }

    fn text(&self) -> Option<&str> {
        self.write.text()
    }

    fn queued(&self) -> Option<&str> {
        self.write.queued()
    }

    fn retryable(&self) -> bool {
        self.write.retryable()
    }

    /// Checks the confirmation and settles the write if it holds. Any open state may confirm:
    /// an earlier attempt may have committed even when a later one failed.
    fn check(&mut self, write: WriteId, evidence: &impl Evidence, now: Instant) -> Option<Settled> {
        if self.state.settled_at().is_some() {
            return None;
        }
        match self.confirm.holds(evidence)? {
            Outcome::Confirmed => {
                self.state = State::Confirmed { at: now };
                Some(Settled::Confirmed { write })
            }
            Outcome::AnsweredElsewhere => {
                self.state = State::AnsweredElsewhere { at: now };
                let Some(approval) = self.write.answer() else {
                    return Some(Settled::Confirmed { write });
                };
                Some(Settled::AnsweredElsewhere {
                    write,
                    approval: approval.clone(),
                })
            }
        }
    }

    fn refuse(&mut self, write: WriteId, why: Refusal, now: Instant) -> Settled {
        self.state = State::Refused {
            at: now,
            why: why.clone(),
        };
        self.then = None;
        match &self.write {
            Write::Session {
                target,
                kind:
                    WriteKind::Send {
                        request,
                        origin: Origin::Composer,
                    },
            } => Settled::SendRefused {
                write,
                target: target.clone(),
                text: request.text.clone(),
                why,
            },
            Write::Session {
                kind:
                    WriteKind::Send {
                        origin: Origin::Feedback { artifact },
                        ..
                    },
                ..
            } => Settled::FeedbackRefused {
                write,
                artifact: artifact.clone(),
                why,
            },
            Write::Artifact {
                target,
                kind: ArtifactWrite::Comment { request, .. },
            } => Settled::CommentRefused {
                write,
                artifact: target.artifact.clone(),
                text: request.text.clone(),
                why,
            },
            Write::Artifact {
                target,
                kind: ArtifactWrite::Resolve { request },
            } => Settled::ResolveRefused {
                write,
                artifact: target.artifact.clone(),
                roots: request.roots.clone(),
                why,
            },
            Write::Session {
                kind: WriteKind::UpdateSession { .. },
                ..
            } => Settled::UpdateRefused { write, why },
            Write::Session {
                kind: WriteKind::EditQueued { .. },
                ..
            } => Settled::EditRefused { write, why },
            Write::Session {
                kind:
                    WriteKind::Answer { .. }
                    | WriteKind::Interrupt
                    | WriteKind::RemoveQueued { .. }
                    | WriteKind::SendQueuedNow { .. },
                ..
            } => Settled::Refused { write, why },
        }
    }
}

/// A change the shell reacts to, returned by `Client::apply` and `Client::tick`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Settled {
    Confirmed {
        write: WriteId,
    },
    /// Put `text` back without overwriting a newer draft.
    SendRefused {
        write: WriteId,
        target: SessionTarget,
        text: String,
        why: Refusal,
    },
    Refused {
        write: WriteId,
        why: Refusal,
    },
    AnsweredElsewhere {
        write: WriteId,
        approval: ApprovalId,
    },
    Unresolved {
        write: WriteId,
    },
    /// The server queued an interrupt-and-send (send-interrupt-controls says it must not).
    InterruptQueued {
        write: WriteId,
    },
    /// Nothing was sent and no thread was resolved.
    FeedbackRefused {
        write: WriteId,
        artifact: ArtifactId,
        why: Refusal,
    },
    /// `text` goes back to the comment editor if it can open there, else to the kept drafts.
    CommentRefused {
        write: WriteId,
        artifact: ArtifactId,
        text: String,
        why: Refusal,
    },
    ResolveRefused {
        write: WriteId,
        artifact: ArtifactId,
        roots: Vec<CommentId>,
        why: Refusal,
    },
    UpdateRefused {
        write: WriteId,
        why: Refusal,
    },
    EditRefused {
        write: WriteId,
        why: Refusal,
    },
    FeedbackAccepted {
        write: WriteId,
        queued: bool,
    },
    /// A send-now found its queued message already delivered (`QUEUED_MESSAGE_SEND_FAILED`):
    /// what the user wanted happened, so it settles as done.
    AlreadyDelivered {
        write: WriteId,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteStatus {
    Posting,
    WaitingForSignIn,
    Accepted,
    Unconfirmed,
    Refused,
    AnsweredElsewhere,
    Unresolved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuitRisk {
    pub unknown_outcome: usize,
}

#[derive(Debug, Default)]
pub(crate) struct Ledger {
    entries: BTreeMap<WriteId, Entry>,
    /// The open answer of each approval, so a second one is refused locally
    /// (`approval-resolve-once`).
    answering: HashMap<ApprovalId, WriteId>,
    next: u64,
}

/// A post the driver must make now. Exactly one `Posted` input answers it.
#[derive(Debug)]
pub(crate) struct Post {
    pub(crate) write: WriteId,
    pub(crate) request: Request,
}

impl Ledger {
    pub(crate) fn open(&mut self, target: SessionTarget, kind: WriteKind) -> (WriteId, Post) {
        self.open_write(Write::Session { target, kind }, None)
    }

    pub(crate) fn open_artifact(
        &mut self,
        target: ArtifactTarget,
        kind: ArtifactWrite,
    ) -> (WriteId, Post) {
        self.open_write(Write::Artifact { target, kind }, None)
    }

    pub(crate) fn open_then(
        &mut self,
        target: SessionTarget,
        kind: WriteKind,
        then: FollowUp,
    ) -> (WriteId, Post) {
        self.open_write(Write::Session { target, kind }, Some(then))
    }

    fn open_write(&mut self, write_of: Write, then: Option<FollowUp>) -> (WriteId, Post) {
        let write = WriteId(self.next);
        self.next += 1;
        if let Some(approval) = write_of.answer() {
            self.answering.insert(approval.clone(), write);
        }
        let entry = Entry {
            confirm: confirmation(&write_of, None),
            write: write_of,
            state: State::Posting,
            retries: 0,
            then,
        };
        let request = entry.request();
        self.entries.insert(write, entry);
        (write, Post { write, request })
    }

    /// Opens the follow-ups of writes now known committed (accepted, or confirmed by rows
    /// after an unknown outcome) and returns their posts. The client drains it after every
    /// `posted` and `observe`, so a due follow-up never waits for a later wake. Each follow-up
    /// is taken from its entry, so it opens once; a refused write dropped its own.
    pub(crate) fn take_due(&mut self) -> Vec<Post> {
        let due: Vec<FollowUp> = self
            .entries
            .values_mut()
            .filter(|entry| {
                matches!(
                    entry.state,
                    State::Accepted { .. } | State::Unconfirmed | State::Confirmed { .. }
                )
            })
            .filter_map(|entry| entry.then.take())
            .collect();
        due.into_iter()
            .map(|FollowUp { target, kind }| self.open_artifact(target, kind).1)
            .collect()
    }

    pub(crate) fn pending_comments<'a>(
        &'a self,
        artifact: &'a ArtifactId,
    ) -> impl Iterator<Item = PendingComment<'a>> + 'a {
        self.entries
            .values()
            .filter_map(move |entry| match &entry.write {
                Write::Artifact {
                    target,
                    kind: ArtifactWrite::Comment { request },
                } if &target.artifact == artifact => Some(PendingComment {
                    request,
                    status: entry.state.status()?,
                }),
                _ => None,
            })
    }

    /// Roots of `artifact` an open resolve names, drawn resolved while it posts.
    pub(crate) fn resolving<'a>(
        &'a self,
        artifact: &'a ArtifactId,
    ) -> impl Iterator<Item = &'a CommentId> + 'a {
        self.entries
            .values()
            .filter(|entry| entry.state.overlays())
            .filter_map(move |entry| match &entry.write {
                Write::Artifact {
                    target,
                    kind: ArtifactWrite::Resolve { request },
                } if &target.artifact == artifact => Some(request.roots.iter()),
                _ => None,
            })
            .flatten()
    }

    /// Whether `artifact`'s feedback to `session` is posting or will be posted again, so a
    /// second `S` is refused instead of sending the same threads twice. Unresolved and settled
    /// sends do not count, so a lost delivery never blocks the next one.
    pub(crate) fn sending(&self, session: &SessionId, artifact: &ArtifactId) -> bool {
        self.entries.values().any(|entry| {
            matches!(
                entry.state,
                State::Posting | State::RetryAt { .. } | State::WaitingForSignIn
            ) && matches!(
                &entry.write,
                Write::Session {
                    target,
                    kind: WriteKind::Send { origin: Origin::Feedback { artifact: sent }, .. },
                } if &target.session == session && sent == artifact
            )
        })
    }

    /// Whether an answer to `approval` is open, for `approval-resolve-once`.
    pub(crate) fn answering(&self, approval: &ApprovalId) -> bool {
        self.answering.contains_key(approval)
    }

    /// The driver's one reply to a post. A reply to a write that is not posting (it already
    /// confirmed from its rows, or the reply is stale) changes nothing.
    pub(crate) fn posted(
        &mut self,
        write: WriteId,
        result: Result<Posted, ApiError>,
        evidence: &impl Evidence,
        now: Instant,
    ) -> Vec<Settled> {
        let Some(entry) = self.entries.get_mut(&write) else {
            return Vec::new();
        };
        // Feedback says it was sent only once the server says how it took the message, as the
        // web's toast follows the reply (useSessionDelivery).
        let feedback_accepted = match (&entry.write, &result) {
            (
                Write::Session {
                    kind:
                        WriteKind::Send {
                            origin: Origin::Feedback { .. },
                            ..
                        },
                    ..
                },
                Ok(Posted::Continue(
                    outcome @ (ContinueOutcome::Queued(_) | ContinueOutcome::Continued(_)),
                )),
            ) => Some(Settled::FeedbackAccepted {
                write,
                queued: matches!(outcome, ContinueOutcome::Queued(_)),
            }),
            _ => None,
        };
        if entry.state != State::Posting {
            // Its row can confirm it before the reply; the reply still says how it was taken.
            return feedback_accepted
                .filter(|_| matches!(entry.state, State::Confirmed { .. }))
                .into_iter()
                .collect();
        }
        let mut settled: Vec<Settled> = feedback_accepted.into_iter().collect();
        match result {
            Ok(Posted::Continue(ContinueOutcome::Rejected { reason })) => {
                settled.push(entry.refuse(write, Refusal::Rejected { reason }, now));
            }
            Ok(posted) => {
                let interrupt_queued = matches!(
                    (&entry.write, &posted),
                    (
                        Write::Session { kind: WriteKind::Send { request, .. }, .. },
                        Posted::Continue(ContinueOutcome::Queued(_)),
                    ) if request.intent == ContinueIntent::InterruptAndSend
                );
                if interrupt_queued {
                    settled.push(Settled::InterruptQueued { write });
                }
                entry.confirm = confirmation(&entry.write, Some(&posted));
                entry.state = State::Accepted { since: now };
                settled.extend(entry.check(write, evidence, now));
            }
            Err(ApiError::Refused {
                code: ErrorCode::QueuedMessageSendFailed,
                ..
            }) if matches!(
                entry.write,
                Write::Session {
                    kind: WriteKind::SendQueuedNow { .. },
                    ..
                }
            ) =>
            {
                entry.state = State::Confirmed { at: now };
                settled.push(Settled::AlreadyDelivered { write });
            }
            Err(ApiError::Unauthorized) => entry.state = State::WaitingForSignIn,
            Err(cause) if cause.outcome_unknown() => {
                if let Some(confirmed) = entry.check(write, evidence, now) {
                    settled.push(confirmed);
                } else if entry.retryable() && entry.retries < POST_RETRIES {
                    entry.state = State::RetryAt {
                        at: now + RETRY_FIRST_DELAY * 2_u32.pow(entry.retries),
                    };
                    entry.retries += 1;
                } else {
                    entry.state = State::Unresolved { since: now, cause };
                    settled.push(Settled::Unresolved { write });
                }
            }
            Err(cause) => settled.push(entry.refuse(write, Refusal::Api(cause), now)),
        }
        self.release_answer(write);
        settled
    }

    pub(crate) fn observe(
        &mut self,
        route: &Route,
        evidence: &impl Evidence,
        now: Instant,
    ) -> Vec<Settled> {
        let settled: Vec<Settled> = self
            .entries
            .iter_mut()
            .filter(|(_, entry)| entry.confirm.reads(route))
            .filter_map(|(write, entry)| entry.check(*write, evidence, now))
            .collect();
        for change in &settled {
            if let Settled::Confirmed { write } | Settled::AnsweredElsewhere { write, .. } = change
            {
                self.release_answer(*write);
            }
        }
        settled
    }

    pub(crate) fn tick(&mut self, now: Instant) -> Vec<Post> {
        self.entries.retain(|_, entry| {
            entry
                .state
                .settled_at()
                .is_none_or(|at| now < at + SETTLED_KEPT_FOR)
        });
        let mut posts = Vec::new();
        for (write, entry) in &mut self.entries {
            match entry.state {
                State::Accepted { since } if now >= since + CONFIRM_SLOW => {
                    entry.state = State::Unconfirmed;
                }
                State::RetryAt { at } if now >= at => {
                    entry.state = State::Posting;
                    posts.push(Post {
                        write: *write,
                        request: entry.request(),
                    });
                }
                _ => {}
            }
        }
        posts
    }

    /// Safe, because a 401 means nothing committed.
    pub(crate) fn resume_after_sign_in(&mut self) -> Vec<Post> {
        self.entries
            .iter_mut()
            .filter(|(_, entry)| entry.state == State::WaitingForSignIn)
            .map(|(write, entry)| {
                entry.state = State::Posting;
                Post {
                    write: *write,
                    request: entry.request(),
                }
            })
            .collect()
    }

    /// A refused or unresolved one gives the row back.
    pub(crate) fn taking_queued(&self, queued: &str) -> bool {
        self.entries.values().any(|entry| {
            entry.queued() == Some(queued)
                && !matches!(
                    entry.state,
                    State::Refused { .. } | State::Unresolved { .. }
                )
        })
    }

    /// The fields open updates of `session` set, the newest last, laid over its row until the
    /// row shows them. A refused update drops out, so the row reads as it was.
    pub(crate) fn patch_of(&self, session: &SessionId) -> Option<SessionPatch> {
        self.entries
            .values()
            .filter(|entry| entry.state.overlays())
            .filter_map(|entry| match &entry.write {
                Write::Session {
                    target,
                    kind: WriteKind::UpdateSession { patch },
                } if target.session == *session => Some(patch),
                _ => None,
            })
            .fold(None, |merged: Option<SessionPatch>, patch| {
                Some(merged.unwrap_or_default().then(patch))
            })
    }

    /// The text an open edit gives `queued`, the newest edit's, shown in the queue until the
    /// row reads it.
    pub(crate) fn edited(&self, queued: &str) -> Option<&str> {
        self.entries
            .values()
            .filter(|entry| entry.state.overlays())
            .filter_map(|entry| match &entry.write {
                Write::Session {
                    kind:
                        WriteKind::EditQueued {
                            queued: edited,
                            text,
                        },
                    ..
                } if edited == queued => Some(text.as_str()),
                _ => None,
            })
            .next_back()
    }

    pub(crate) fn take_unresolved(&mut self, write: WriteId) -> Option<(SessionTarget, String)> {
        let entry = self.entries.get(&write)?;
        if !matches!(entry.state, State::Unresolved { .. }) {
            return None;
        }
        let text = entry.text()?.to_owned();
        let entry = self.entries.remove(&write)?;
        let Write::Session { target, .. } = entry.write else {
            return None;
        };
        Some((target, text))
    }

    pub(crate) fn next_deadline(&self) -> Option<Instant> {
        self.entries
            .values()
            .filter_map(|entry| match &entry.state {
                State::Accepted { since } => Some(*since + CONFIRM_SLOW),
                State::RetryAt { at } => Some(*at),
                state => state.settled_at().map(|at| at + SETTLED_KEPT_FOR),
            })
            .min()
    }

    pub(crate) fn quit_risk(&self) -> Option<QuitRisk> {
        let unknown_outcome = self
            .entries
            .values()
            .filter(|entry| entry.state.outcome_unknown())
            .count();
        (unknown_outcome > 0).then_some(QuitRisk { unknown_outcome })
    }

    /// The open and recently refused writes of one session, oldest first, for the view. The
    /// `&str` is a send's text, rendered as a pending row below the transcript until its
    /// confirmation holds, then never again, so the saved row is the only copy; pending rows
    /// never enter the synced tables, so they cannot flicker against the synced row.
    pub(crate) fn of_session<'a>(
        &'a self,
        session: &'a SessionId,
    ) -> impl Iterator<Item = (WriteId, &'a str, WriteStatus)> + 'a {
        self.entries
            .iter()
            .filter(move |(_, entry)| {
                entry
                    .write
                    .session()
                    .is_some_and(|target| target.session == *session)
            })
            .filter(|(_, entry)| entry.write.has_pending_row())
            .filter_map(|(write, entry)| {
                Some((*write, entry.text().unwrap_or(""), entry.state.status()?))
            })
    }

    /// Frees the approval for another answer once this write's answer settled or ran out of
    /// retries; an unresolved answer still confirms from the row, but must not lock it.
    fn release_answer(&mut self, write: WriteId) {
        let Some(entry) = self.entries.get(&write) else {
            return;
        };
        let open = matches!(
            entry.state,
            State::Posting
                | State::RetryAt { .. }
                | State::WaitingForSignIn
                | State::Accepted { .. }
                | State::Unconfirmed
        );
        if let (false, Some(approval)) = (open, entry.write.answer())
            && self.answering.get(approval) == Some(&write)
        {
            self.answering.remove(approval);
        }
    }
}
