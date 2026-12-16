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

use std::collections::HashMap;

use crate::client::Want;
use crate::domain::{Approval, ApprovalId, Decision, QueuedMessage, SessionId};
use crate::store::{Store, Synced, Table};
use crate::sync::{Delta, Route};
use crate::writes::{AnswerRefused, Delivery, SessionTarget, SubmitRefused, WriteKind};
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
/// bandwidth of both).
pub(crate) fn wanted(target: &SessionTarget, store: &Store) -> Vec<Want> {
    let _ = (target, store);
    todo!()
}

/// What a submit becomes, decided against the session's tables. With an approval pending,
/// the text denies the oldest one as feedback (`submit-with-approval-check`); otherwise it is
/// a send with one `UUIDv7` minted here, once, used as both `messageId` and `eventId`.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) fn submit(
    store: &Store,
    target: &SessionTarget,
    text: String,
    delivery: Delivery,
) -> Result<WriteKind, SubmitRefused> {
    // TODO: Empty; NotLoaded until the session row and approvals are loaded;
    // NoPromptAccess (computeSessionPermissions); CannotDeliver (queue-vs-send-capability).
    let _ = (store, target, text, delivery);
    todo!()
}

/// An answer to one approval. Refused locally when the row is not pending, so the
/// never-arriving txid of an already resolved approval cannot hang it.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) fn answer(
    store: &Store,
    target: &SessionTarget,
    approval: ApprovalId,
    decision: Decision,
) -> Result<WriteKind, AnswerRefused> {
    let _ = (store, target, approval, decision);
    todo!()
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
