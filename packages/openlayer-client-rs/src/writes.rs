//! The write ledger: every write the user makes, from compose to confirmed, in one place.
//!
//! A write carries its target explicitly and its client ids from the moment it is composed.
//! Its state is a machine with no edge from "the server accepted it" to "failed". How it is
//! confirmed is decided by one function, [`confirmation`]. It holds ids and text, never a
//! shape handle, so it cannot keep a left session's shapes alive. The quit guard reads it,
//! so every kind of write counts, slice B's feedback included.
//!
//! Retries post the same request, never a new one. `sessions.v2.continue` is idempotent per
//! message id (ADR 0011, Open), and `approvals.resolve` succeeds on a resolved approval, so a
//! transport error or 5xx on a send or an answer posts the same request again up to
//! [`POST_RETRIES`] times with backoff. After that the write is `Unresolved`, still watching
//! for its rows; sending the text again is the user's choice and a new message. An interrupt
//! carries no id the server could match a repeat against, so it is never retried.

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
/// Settled writes are kept this long so the view can say what happened, then pruned.
pub(crate) const SETTLED_KEPT_FOR: Duration = Duration::from_secs(30);
/// Same-request reposts of a send or an answer whose outcome is unknown.
pub(crate) const POST_RETRIES: u32 = 3;
/// The first repost waits this long; each next one waits twice as long.
const RETRY_FIRST_DELAY: Duration = Duration::from_millis(500);

/// Identifies one write in the ledger and in the driver's replies.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WriteId(u64);

/// The session a write targets. A write never reads "the current session".
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SessionTarget {
    pub task: TaskId,
    pub session: SessionId,
}

/// How the user asked to deliver composed text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    /// `S` or Enter: what the web's send button does, a queue while the agent runs and a send
    /// otherwise.
    Send,
    /// `Q`: queue behind the running turn; a send where the web offers no queue.
    Queue,
    /// Interrupt the turn and send.
    InterruptAndSend,
}

/// What a submit did. `submit-with-approval-check`: with an approval pending, the text
/// denies the oldest pending approval as feedback instead of sending.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Submitted {
    Sending(WriteId),
    DeniedApproval {
        write: WriteId,
        approval: ApprovalId,
    },
}

/// Why a submit did nothing. The text comes back so the composer keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubmitRefused {
    Empty,
    /// `queue-vs-send-capability`: this status neither sends nor queues (launching, stopping).
    CannotDeliver {
        text: String,
    },
    /// No prompt access (`computeSessionPermissions`, multiplayer window).
    NoPromptAccess {
        text: String,
    },
    /// The session's rows have not loaded, so the rules above cannot be checked yet.
    NotLoaded {
        text: String,
    },
    /// The session's host is offline, so nothing would run it (the web disables the composer).
    HostOffline {
        text: String,
    },
}

/// Why removing or sending a queued message now did nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueuedRefused {
    /// The message is delivered, gone, or already being removed or sent.
    NotPending,
    /// An edit with no text; removing the message is `dd`.
    Empty,
}

/// Why a resend did nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResendRefused {
    /// The write is not an unresolved send: it confirmed, was refused, or is gone.
    NotUnresolved,
    /// The text could not be submitted again now.
    Submit(SubmitRefused),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnswerRefused {
    /// The store shows the approval answered or gone: no call, so no hang on a txid that
    /// never arrives.
    NotPending,
    /// One answer per approval id in flight (`approval-resolve-once`).
    AlreadyAnswering,
    NotLoaded,
}

/// What the driver must post. Built once at compose time.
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

/// What a successful post returned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Posted {
    Continue(ContinueOutcome),
    Txid(TxId),
}

/// Every kind of write, closed. Each variant belongs to one journey, which builds it;
/// slice B adds its feedback writes here, and the exhaustive matches in [`confirmation`] and
/// `Ledger::posted` show every place a new kind must be handled.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WriteKind {
    /// Send, queue, or interrupt-and-send. The sessions journey builds it from the composer,
    /// the artifacts journey from an artifact's feedback; `origin` says which, so a feedback
    /// send is identified by what it is, never by its text.
    Send {
        request: ContinueRequest,
        origin: Origin,
    },
    /// Approve or deny one approval, a deny maybe with feedback. The sessions journey.
    Answer {
        approval: ApprovalId,
        decision: Decision,
        request: ResolveRequest,
    },
    /// Interrupt the running turn. The sessions journey.
    Interrupt,
    /// Take a pending queued message off the queue. The sessions journey.
    RemoveQueued { queued: QueuedMessageId },
    /// Deliver a pending queued message now. The sessions journey.
    SendQueuedNow { queued: QueuedMessageId },
    /// Replace a pending queued message's text. The sessions journey. Never reposted: a
    /// delivered row refuses it.
    EditQueued {
        queued: QueuedMessageId,
        text: String,
    },
    /// `sessions.update` of the fields in `patch`. The sessions journey. A set is
    /// idempotent, so it is reposted.
    UpdateSession { patch: SessionPatch },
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

    /// A send of `artifact`'s exported feedback, otherwise the same message as a composer send.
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

    /// An answer to one approval; a deny may carry the user's text as feedback. The TUI
    /// never sends permission suggestions, so an approve has no `setMode` one to drop
    /// (useApprovalActions.ts:56).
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

/// The predicate over the store that confirms a write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Confirmation {
    /// A send: a row with its id in the queued or the events shape, or its txid on the route
    /// the outcome names. Row presence works before the post answers, across a refetch, and
    /// for an unresolved post whose outcome is unknown.
    Message {
        rows: [(Route, Uuid); 2],
        txid: Option<(Route, TxId)>,
    },
    /// The approval row is no longer pending. Equal decision: confirmed; different decision:
    /// answered elsewhere (last writer wins on the server).
    ApprovalSettled {
        route: Route,
        session: SessionId,
        approval: ApprovalId,
        decision: Decision,
    },
    /// The transaction reached this shape (headers.txids or snapshot-end visibility). `None`
    /// until the post returns the txid.
    Txid { route: Route, txid: Option<TxId> },
    /// The queued row left the pending state or the shape (removed, or delivered), or the
    /// txid reached the queued shape. A send-now on a working session only flags the row for
    /// the interrupt's drain, so the row stays pending until the turn stops; the txid is the
    /// web's evidence for both kinds (sendQueuedMessageNowAndAwaitSync).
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

/// The one place that decides how a write confirms. Every write kind, every outcome.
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

/// What the ledger reads to confirm a write. The store is the one production reader.
pub(crate) trait Evidence {
    fn has_row(&self, route: &Route, key: &str) -> bool;
    fn has_txid(&self, route: &Route, txid: TxId) -> bool;
    /// `None` while the session's approvals are not followed or the row is not in them.
    fn approval_status(&self, session: &SessionId, approval: &ApprovalId)
    -> Option<ApprovalStatus>;
    /// Whether the queued row is still pending; `false` once it is delivered or gone, `None`
    /// while the session's queued messages are not loaded.
    fn queued_pending(&self, session: &SessionId, queued: &str) -> Option<bool>;
    /// The queued row's text, while the session's queued messages hold it.
    fn queued_text(&self, session: &SessionId, queued: &str) -> Option<&str>;
    /// The session row as the task's sessions or Home's shape holds it.
    fn session_row(&self, task: &TaskId, session: &SessionId) -> Option<&Session>;
    /// Where a thread root stands on the task's comments shape. `None` only while that shape
    /// has not loaded: a root missing from a loaded shape is [`RootState::Gone`], never `None`,
    /// so a resolve never waits on a root that cannot come back.
    fn root(&self, task: &TaskId, root: &CommentId) -> Option<RootState>;
}

/// A thread root as a resolve's confirmation reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RootState {
    Open,
    Resolved,
    /// Deleted, or left the shape: nothing is left to resolve.
    Gone,
}

impl RootState {
    /// Whether a resolve naming this root is done with it.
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

/// A write's life. Settled states are pruned after `SETTLED_KEPT_FOR`.
#[derive(Debug, Clone, PartialEq, Eq)]
enum State {
    /// The post is in flight. Outcome unknown: the quit guard asks.
    Posting,
    /// The last post's outcome is unknown; the same request posts again at `at`.
    RetryAt {
        at: Instant,
    },
    /// A 401: nothing committed. The same request posts again on a new credential epoch.
    WaitingForSignIn,
    /// The server committed it. Waiting for its confirmation on the store.
    Accepted {
        since: Instant,
    },
    /// Committed and late. Not a failure; still confirms.
    Unconfirmed,
    Confirmed {
        at: Instant,
    },
    /// The server refused it; nothing committed. For a send the text went back to the shell.
    Refused {
        at: Instant,
        why: Refusal,
    },
    /// Another client answered the approval first, differently.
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

    /// Whether an optimistic change still shows over its row: until it confirms or is refused.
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

    /// What the pending row shows; `None` once confirmed, because the saved row replaces it.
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

/// The artifact a comment or resolve writes to, with the task whose comments shape confirms
/// it. Comments need no session: the task screen comments too.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ArtifactTarget {
    pub task: TaskId,
    pub artifact: ArtifactId,
}

/// Every artifacts-journey write, closed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ArtifactWrite {
    /// `comments.create` with a client-minted id.
    Comment { request: CreateCommentRequest },
    /// `comments.resolveBatch` of one artifact's roots.
    Resolve { request: ResolveCommentsRequest },
}

/// A write the ledger opens when another is known to have committed. Send-and-resolve is a
/// send with this follow-up: the threads are resolved only after the server accepted the
/// message (S9 D1), and exactly once, because `Entry::then` is taken, never cloned.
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

    /// A send's text, for its pending row under the transcript.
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

    /// Whether the write shows as a pending row under the transcript: what the user sent or
    /// answered. A queue change shows in the queue, and an update in the session's header.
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

    /// The queued message this write takes off the queue, hidden from the queue while it is
    /// open, as the web removes it at once.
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
            // A repeated create carries the same id, which the primary key refuses, and a
            // repeated resolve finds the rows resolved: neither can double.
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
    /// Opened once this write is known committed: accepted by the server, or confirmed by its
    /// rows after an unknown outcome. Dropped if it is refused.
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
    /// A send refused before acceptance: put `text` back in the composer of `target` if it is
    /// empty (continue-v2-optimistic). [`Settled::draft_for`] applies that rule.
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
    /// The outcome is unknown; the pending row offers to send the text again.
    Unresolved {
        write: WriteId,
    },
    /// The server queued an interrupt-and-send (send-interrupt-controls says it must not).
    InterruptQueued {
        write: WriteId,
    },
    /// An artifact's feedback send refused before acceptance. Nothing was sent and no thread
    /// was resolved; the composer is untouched, and `S` sends the threads again.
    FeedbackRefused {
        write: WriteId,
        artifact: ArtifactId,
        why: Refusal,
    },
    /// A comment refused before acceptance: its thread leaves the pane, and `text` goes back to
    /// the comment editor of `artifact` if that editor is empty (comment-v2-optimistic).
    CommentRefused {
        write: WriteId,
        artifact: ArtifactId,
        text: String,
        why: Refusal,
    },
    /// A resolve refused, after a send-and-resolve or `r`: the threads stay open and the pane
    /// offers to resolve these roots again, as the web's delivery control does.
    ResolveRefused {
        write: WriteId,
        artifact: ArtifactId,
        roots: Vec<CommentId>,
        why: Refusal,
    },
    /// A session update refused: the session shows its fields as they were.
    UpdateRefused {
        write: WriteId,
        why: Refusal,
    },
    /// A queued edit refused, such as for a message already delivered: the queue shows the
    /// text as it was.
    EditRefused {
        write: WriteId,
        why: Refusal,
    },
    /// The server took an artifact's feedback: sent to the agent, or `queued` behind its turn.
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

impl Settled {
    /// The text a refused send returns to the composer showing `target` whose content is
    /// `composer`: only to the same target, and only when the composer is empty, so a newer
    /// draft is never overwritten.
    pub fn draft_for(&self, target: &SessionTarget, composer: &str) -> Option<&str> {
        match self {
            Self::SendRefused {
                target: refused,
                text,
                ..
            } if refused == target && composer.trim().is_empty() => Some(text),
            _ => None,
        }
    }
}

/// What the view shows for one write.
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

/// Writes whose outcome is unknown or not yet posted. `Some` makes quitting ask once
/// (ADR-41, rule 1 of keys).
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
    /// Opens a write built by its journey and returns the post to make.
    pub(crate) fn open(&mut self, target: SessionTarget, kind: WriteKind) -> (WriteId, Post) {
        self.open_write(Write::Session { target, kind }, None)
    }

    /// Opens a comment or resolve write built by the artifacts journey.
    pub(crate) fn open_artifact(
        &mut self,
        target: ArtifactTarget,
        kind: ArtifactWrite,
    ) -> (WriteId, Post) {
        self.open_write(Write::Artifact { target, kind }, None)
    }

    /// A send whose follow-up the ledger opens once the send is known committed: feedback with
    /// send-and-resolve. The send itself is the sessions journey's write, unchanged.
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

    /// The comments this client is posting on `artifact`, merged into its projection.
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
            .filter(|entry| entry.state.status().is_some())
            .filter_map(move |entry| match &entry.write {
                Write::Artifact {
                    target,
                    kind: ArtifactWrite::Resolve { request },
                } if &target.artifact == artifact => Some(request.roots.iter()),
                _ => None,
            })
            .flatten()
    }

    /// Whether `artifact`'s feedback to `session` is posting now, so a second `S` is refused
    /// instead of sending the same threads twice. Unresolved and settled sends do not count,
    /// so a lost delivery never blocks the next one.
    pub(crate) fn sending(&self, session: &SessionId, artifact: &ArtifactId) -> bool {
        self.entries.values().any(|entry| {
            entry.state == State::Posting
                && matches!(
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

    /// Re-checks every open write whose confirmation reads `route`. Called by the client after
    /// each delta; O(open writes).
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

    /// Timers: accepted writes turn unconfirmed, settled writes are pruned, and reposts that
    /// are due return as posts of the same request.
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

    /// A new credential: writes parked on a 401 post again with the same request. Safe,
    /// because a 401 means nothing committed.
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

    /// Whether a write is taking `queued` off the queue (removing or sending it now). A refused
    /// or unresolved one gives the row back, so a message that is still queued stays in view.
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

    /// The text of an unresolved send, for `Client::resend`; the entry is dismissed.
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
