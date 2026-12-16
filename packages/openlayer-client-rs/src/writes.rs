//! The write ledger: every write the user makes, from compose to confirmed, in one place.
//!
//! A write carries its target explicitly and its client ids from the moment it is composed.
//! Its state is a machine with no edge from "the server accepted it" to "failed". How it is
//! confirmed is decided by one function, [`confirmation`]. It holds ids and text, never a
//! shape handle, so it cannot keep a left session's shapes alive. The quit guard reads it,
//! so every kind of write counts, slice B's feedback included.
//!
//! The ledger never retries a post by itself (ADR 0011). A spike showed that a retried
//! `continue` after a success wedges the daemon's drain, and with fresh ids it delivers the
//! message twice. A transport error or 5xx leaves the write `Unresolved`, still watching for
//! its rows; sending the text again is the user's choice and a new message.

use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::api::{ContinueIntent, ContinueOutcome, ContinueRequest, ResolveRequest};
use crate::domain::{ApprovalId, Decision, SessionId, TaskId, TxId};
use crate::error::ApiError;
use crate::store::Store;
use crate::sync::Route;

/// After this long without confirmation an accepted write shows as unconfirmed. It is not a
/// failure: the server committed it, and it still confirms when its row arrives.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) const CONFIRM_SLOW: Duration = Duration::from_secs(10);
/// Settled writes are kept this long so the view can say what happened, then pruned.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) const SETTLED_KEPT_FOR: Duration = Duration::from_secs(30);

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
    /// `S` or Enter: send now; on a working session the server queues it.
    Send,
    /// `Q`: queue behind the running turn.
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
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum Request {
    Continue(ContinueRequest),
    Resolve(ResolveRequest),
    Interrupt(SessionId),
}

/// What a successful post returned.
#[derive(Debug, Clone, PartialEq, Eq)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum Posted {
    Continue(ContinueOutcome),
    Txid(TxId),
}

/// Every kind of write, closed. Each variant belongs to one journey, which builds it;
/// slice B adds its feedback writes here, and the exhaustive matches in [`confirmation`] and
/// `Ledger::posted` show every place a new kind must be handled.
#[derive(Debug, Clone, PartialEq, Eq)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum WriteKind {
    /// Send, queue, or interrupt-and-send. The sessions journey.
    Send { request: ContinueRequest },
    /// Approve or deny one approval, a deny maybe with feedback. The sessions journey.
    Answer {
        approval: ApprovalId,
        decision: Decision,
        request: ResolveRequest,
    },
    /// Interrupt the running turn. The sessions journey.
    Interrupt,
}

impl WriteKind {
    /// A send of `text` with one fresh `UUIDv7`, used as both `messageId` and `eventId`: the
    /// daemon's drain inserts the event with the queued row's id, so one id carries a message
    /// from queued to delivered (ADR 0011).
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn send(session: SessionId, text: String, delivery: Delivery) -> Self {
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
        }
    }
}

/// The predicate over the store that confirms a write.
#[derive(Debug, Clone, PartialEq, Eq)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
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
        approval: ApprovalId,
        decision: Decision,
    },
    /// The transaction reached this shape (headers.txids or snapshot-end visibility). `None`
    /// until the post returns the txid.
    Txid { route: Route, txid: Option<TxId> },
}

/// The one place that decides how a write confirms. Every write kind, every outcome.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) fn confirmation(
    kind: &WriteKind,
    target: &SessionTarget,
    posted: Option<&Posted>,
) -> Confirmation {
    // TODO:
    // Send{request}: Message{rows: [(SessionQueued(s), id), (SessionEvents(s), id)], txid:
    //   Queued(tx) -> (SessionQueued(s), tx), Continued(tx) -> (SessionEvents(s), tx)}, so it
    //   is installed at submit time and checked while the post is in flight.
    // Answer{approval, decision}: ApprovalSettled{SessionApprovals(s), approval, decision}.
    // Interrupt: Txid{TaskSessions(task), txid from posted}.
    let _ = (kind, target, posted);
    todo!()
}

/// A write's life. Settled states are pruned after `SETTLED_KEPT_FOR`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
enum State {
    /// The post is in flight. Outcome unknown: the quit guard asks.
    Posting,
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
    /// A transport error or 5xx: the outcome is unknown. Still watching for its rows, which
    /// confirm it. The text stays visible on the pending row; nothing is restored or retried.
    Unresolved {
        since: Instant,
        cause: ApiError,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    Rejected { reason: String },
    Api(ApiError),
}

#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
struct Entry {
    target: SessionTarget,
    kind: WriteKind,
    confirm: Confirmation,
    state: State,
}

/// A change the shell reacts to, returned by `Client::apply` and `Client::tick`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Settled {
    Confirmed {
        write: WriteId,
    },
    /// A send refused before acceptance: put `text` back in the composer of `target` if it is
    /// empty (continue-v2-optimistic).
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
}

/// What the view shows for one write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteStatus {
    Posting,
    WaitingForSignIn,
    Accepted,
    Unconfirmed,
    Confirmed,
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
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct Ledger {
    entries: BTreeMap<WriteId, Entry>,
    answering: HashMap<ApprovalId, WriteId>,
    next: u64,
}

/// A post the driver must make now. Exactly one `Posted` input answers it.
#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct Post {
    pub(crate) write: WriteId,
    pub(crate) request: Request,
}

impl Ledger {
    /// Opens a write built by its journey and returns the post to make.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn open(&mut self, target: SessionTarget, kind: WriteKind) -> (WriteId, Post) {
        // TODO: id = WriteId(next++); confirm = confirmation(&kind, &target, None); an Answer
        // registers in `answering`; state Posting; the Post carries the kind's request.
        let _ = (target, kind, &mut self.next, &mut self.answering);
        todo!()
    }

    /// The driver's one reply to a post.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn posted(
        &mut self,
        write: WriteId,
        result: Result<Posted, ApiError>,
        store: &Store,
        now: Instant,
    ) -> Vec<Settled> {
        // TODO:
        // Ok(Continue(Rejected)) -> Refused; a send also SendRefused with its text.
        // Ok(Continue(Queued)) for InterruptAndSend -> also Settled::InterruptQueued.
        // Ok(_) -> confirm = confirmation(kind, target, Some(posted)); Accepted{since: now};
        //   then check the store at once (the txid or row may already be in).
        // Err(Unauthorized) -> WaitingForSignIn (resumes on a new credential, same request).
        // Err(e) if e.outcome_unknown() -> rows present -> Confirmed; else
        //   Unresolved{since: now, cause} and Settled::Unresolved. Never a retry.
        // Err(refused) -> Refused; a send returns its text.
        let _ = (write, result, store, now);
        todo!()
    }

    /// Re-checks every open write whose confirmation reads `route`. Called by the client after
    /// each delta; O(open writes).
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn observe(&mut self, route: &Route, store: &Store, now: Instant) -> Vec<Settled> {
        let _ = (route, store, now);
        todo!()
    }

    /// Timers: accepted writes turning unconfirmed, settled writes pruned.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn tick(&mut self, now: Instant) -> Vec<Settled> {
        let _ = now;
        todo!()
    }

    /// A new credential: writes parked on a 401 post again with the same request. Safe,
    /// because a 401 means nothing committed.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn resume_after_sign_in(&mut self) -> Vec<Post> {
        todo!()
    }

    /// The text of an unresolved send, for `Client::resend`; the entry is dismissed.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn take_unresolved(&mut self, write: WriteId) -> Option<(SessionTarget, String)> {
        let _ = write;
        todo!()
    }

    pub(crate) fn next_deadline(&self) -> Option<Instant> {
        todo!()
    }

    pub(crate) fn quit_risk(&self) -> Option<QuitRisk> {
        let unknown_outcome = self
            .entries
            .values()
            .filter(|entry| {
                matches!(
                    entry.state,
                    State::Posting | State::WaitingForSignIn | State::Unresolved { .. }
                )
            })
            .count();
        (unknown_outcome > 0).then_some(QuitRisk { unknown_outcome })
    }

    /// The open and recently settled writes of one session, oldest first, for the view.
    #[expect(
        clippy::unused_self,
        reason = "scaffold: the filled-in body reads the ledger"
    )]
    pub(crate) fn of_session<'a>(
        &'a self,
        session: &'a SessionId,
    ) -> impl Iterator<Item = (WriteId, &'a str, WriteStatus)> + 'a {
        // TODO: map State to WriteStatus; the &str is a send's text, rendered as a pending row
        // below the transcript until its confirmation holds. Pending rows never enter the
        // synced tables, so an id mismatch between the optimistic and synced row cannot flicker.
        let _ = session;
        std::iter::empty()
    }
}
