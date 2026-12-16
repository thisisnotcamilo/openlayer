//! The sessions journey: following one session and writing to it (ADR 0011).
//!
//! It owns, per followed session, the events, queued-messages, and approvals tables, the live
//! text, and the turn-segmented transcript over the carried-over fold. It owns the
//! `Focus::Session` variant and the session write kinds (send, answer, interrupt); the
//! ledger in `crate::writes` tracks them. The read view over it is in `crate::view`.

#[cfg_attr(
    not(feature = "parity"),
    expect(dead_code, reason = "carried fork rules for a later slice")
)]
pub(crate) mod fork;
#[cfg_attr(
    not(feature = "parity"),
    expect(dead_code, reason = "carried launch rules for the launch slice")
)]
pub(crate) mod launch;
pub(crate) mod live;
pub(crate) mod transcript;
pub(crate) mod turns;
#[cfg(test)]
mod write_tests;

use std::collections::HashMap;

use crate::client::Want;
use crate::domain::{
    Approval, ApprovalId, ApprovalStatus, Decision, QueuedMessage, Session, SessionId,
    SessionStatus,
};
use crate::store::{Store, Synced, Table};
use crate::sync::{Delta, Route};
use crate::writes::{AnswerRefused, Delivery, Ledger, SessionTarget, SubmitRefused, WriteKind};
use live::{LiveStatus, LiveTextState, StreamValue};
use turns::{EventLog, TranscriptCache};

/// Every followed session's tables. A session is here while its shapes run: the open one,
/// and the one under the session list's cursor whose approvals are wanted.
#[derive(Debug, Default)]
pub(crate) struct SessionTables {
    pub(crate) followed: HashMap<SessionId, Followed>,
}

/// One followed session.
#[derive(Debug, Default)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) struct Followed {
    pub(crate) events: Option<Synced<EventLog>>,
    pub(crate) queued: Option<Synced<Table<QueuedMessage>>>,
    pub(crate) approvals: Option<Synced<Table<Approval>>>,
    pub(crate) live: Option<Live>,
    /// Kept current by `apply`, right after the rows it derives from.
    pub(crate) transcript: TranscriptCache,
}

/// One followed session's live text and reader state.
#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct Live {
    pub(crate) status: LiveStatus,
    pub(crate) text: LiveTextState,
}

/// `Focus::Session`: the task's scoped sessions and the session's three shapes first, then
/// the live reader once the events shape is live (ADR-44: hydrating in parallel halves the
/// bandwidth of both). "Live" is the first `up-to-date`, not the current state, so a shape
/// that starts retrying later does not stop the reader.
pub(crate) fn wanted(target: &SessionTarget, store: &Store) -> Vec<Want> {
    let session = &target.session;
    let mut wants = vec![
        Want::Shape(Route::TaskSessions(target.task.clone())),
        Want::Shape(Route::SessionEvents(session.clone())),
        Want::Shape(Route::SessionQueued(session.clone())),
        Want::Shape(Route::SessionApprovals(session.clone())),
    ];
    let events_live = store
        .sessions
        .followed(session)
        .and_then(|followed| followed.events.as_ref())
        .is_some_and(|events| events.health.loaded);
    if events_live {
        wants.push(Want::Live(session.clone()));
    }
    wants
}

/// What submit and answer decide on. `None` while that part has not loaded.
struct Facts<'a> {
    session: Option<&'a Session>,
    approvals: Option<&'a [Approval]>,
}

impl<'a> Facts<'a> {
    #[expect(
        dead_code,
        reason = "scaffold: submit and answer are called once wave 2 wires them"
    )]
    fn of(store: &'a Store, target: &SessionTarget) -> Self {
        Self {
            session: store.home.session(&target.task, &target.session),
            approvals: store
                .sessions
                .followed(&target.session)
                .and_then(|followed| followed.approvals.as_ref())
                .filter(|approvals| approvals.health.loaded)
                .map(|approvals| approvals.table.rows()),
        }
    }

    /// The oldest pending approval no open answer already covers.
    fn oldest_pending(&self, ledger: &Ledger) -> Option<&'a Approval> {
        self.approvals?
            .iter()
            .filter(|row| row.status == ApprovalStatus::Pending && !ledger.answering(&row.id))
            .min_by(|a, b| (a.created_at_ms, &a.id).cmp(&(b.created_at_ms, &b.id)))
    }
}

/// `queue-vs-send-capability` (getSessionDeliveryCapability): these statuses queue or send;
/// the rest (launching, resuming, interrupting) only allow copying the text.
fn can_deliver(status: SessionStatus) -> bool {
    match status {
        SessionStatus::Running
        | SessionStatus::NeedsApproval
        | SessionStatus::WaitingForUsageLimit
        | SessionStatus::ReadyForInput
        | SessionStatus::Interrupted
        | SessionStatus::Failed
        | SessionStatus::Lost => true,
        SessionStatus::ReadyForLaunch
        | SessionStatus::WaitingForWorkspace
        | SessionStatus::Draft
        | SessionStatus::Launching
        | SessionStatus::InterruptRequested
        | SessionStatus::Resuming => false,
    }
}

/// What a submit becomes, decided against the session's tables. With an approval pending,
/// the text denies the oldest one as feedback (`submit-with-approval-check`); otherwise it is
/// a send with one `UUIDv7` minted here, once, used as both `messageId` and `eventId`.
#[expect(
    dead_code,
    reason = "scaffold: Client::submit calls it once wave 2 fills it in"
)]
pub(crate) fn submit(
    store: &Store,
    ledger: &Ledger,
    target: &SessionTarget,
    text: String,
    delivery: Delivery,
) -> Result<WriteKind, SubmitRefused> {
    decide_submit(&Facts::of(store, target), ledger, target, text, delivery)
}

fn decide_submit(
    facts: &Facts<'_>,
    ledger: &Ledger,
    target: &SessionTarget,
    text: String,
    delivery: Delivery,
) -> Result<WriteKind, SubmitRefused> {
    if text.trim().is_empty() {
        return Err(SubmitRefused::Empty);
    }
    let (Some(session), Some(_)) = (facts.session, facts.approvals) else {
        return Err(SubmitRefused::NotLoaded { text });
    };
    if let Some(oldest) = facts.oldest_pending(ledger) {
        return Ok(WriteKind::answer(
            oldest.id.clone(),
            Decision::Deny,
            Some(text),
        ));
    }
    if !can_deliver(session.status) {
        return Err(SubmitRefused::CannotDeliver { text });
    }
    Ok(WriteKind::send(target.session.clone(), text, delivery))
}

/// An answer to one approval. Refused locally when the row is not pending, so the
/// never-arriving txid of an already resolved approval cannot hang it, and while another
/// answer to it is open (`approval-resolve-once`).
#[expect(
    dead_code,
    reason = "scaffold: Client::answer calls it once wave 2 fills it in"
)]
pub(crate) fn answer(
    store: &Store,
    ledger: &Ledger,
    target: &SessionTarget,
    approval: ApprovalId,
    decision: Decision,
) -> Result<WriteKind, AnswerRefused> {
    decide_answer(&Facts::of(store, target), ledger, approval, decision)
}

fn decide_answer(
    facts: &Facts<'_>,
    ledger: &Ledger,
    approval: ApprovalId,
    decision: Decision,
) -> Result<WriteKind, AnswerRefused> {
    let approvals = facts.approvals.ok_or(AnswerRefused::NotLoaded)?;
    if ledger.answering(&approval) {
        return Err(AnswerRefused::AlreadyAnswering);
    }
    match approvals.iter().find(|row| row.id == approval) {
        Some(row) if row.status == ApprovalStatus::Pending => {
            Ok(WriteKind::answer(approval, decision, None))
        }
        _ => Err(AnswerRefused::NotPending),
    }
}

impl SessionTables {
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn apply(&mut self, route: &Route, delta: Delta) {
        // TODO: events: extend_and_sort for Partial and Replace, upsert and remove for
        // UpToDate; each upserted id hands its live block off, and the newest saved row
        // suppresses passed blocks. Then TranscriptCache::update with the change. Queued and
        // approvals: per-row upsert and remove, then the cache's queued or approvals change.
        let _ = (route, delta);
        todo!()
    }

    /// Applies one reply's stream values to the session's live text.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn apply_live(&mut self, session: &SessionId, values: Vec<StreamValue>) {
        let _ = (session, values);
        todo!()
    }

    pub(crate) fn followed(&self, session: &SessionId) -> Option<&Followed> {
        self.followed.get(session)
    }
}
