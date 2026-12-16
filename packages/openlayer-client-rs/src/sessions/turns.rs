//! The transcript, folded one turn at a time so a change costs the size of its turn, not the
//! session (live update 100 ms on a 1,500-event session, ADR 0005).
//!
//! The carried-over `transcript::fold` stays the reference: each turn is folded by calling it
//! on that turn's contiguous slice of events. A differential test folds every corpus session
//! whole and by turns and expects equal items, so the parity goldens keep checking both.

use std::collections::HashMap;
use std::sync::Arc;

use super::transcript::TranscriptItem;
use crate::domain::{Approval, ConversationEvent, EventId, QueuedMessage};

/// One session's saved events in the web's display order, `(created_at, id)`.
///
/// A sorted `Vec` so a turn is a contiguous slice the fold reads in place. Appends, the live
/// case, are O(1); an out-of-order insert shifts the tail, which happens during a first load
/// (sorted once per partial delta instead) and on rare backdated rows.
#[derive(Debug, Default)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct EventLog {
    rows: Vec<ConversationEvent>,
    /// `created_at` by id, so an update or delete finds its row by binary search.
    created_at: HashMap<EventId, i64>,
}

impl EventLog {
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn rows(&self) -> &[ConversationEvent] {
        &self.rows
    }

    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn contains(&self, id: &str) -> bool {
        self.created_at.contains_key(id)
    }

    /// Inserts or replaces; returns the row's position.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    #[expect(
        clippy::needless_pass_by_value,
        reason = "scaffold: the filled-in body moves it"
    )]
    pub(crate) fn upsert(&mut self, row: ConversationEvent) -> usize {
        // TODO: if the id exists with a different created_at, remove it first; then
        // partition_point by (created_at_ms, id) and insert (or replace in place).
        let _ = row;
        todo!()
    }

    /// Removes by id; returns the position it held.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn remove(&mut self, id: &str) -> Option<usize> {
        let _ = id;
        todo!()
    }

    /// Bulk load for `Partial` and `Replace` deltas: extend, then one sort.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    #[expect(
        clippy::needless_pass_by_value,
        reason = "scaffold: the filled-in body moves it"
    )]
    pub(crate) fn extend_and_sort(&mut self, rows: Vec<ConversationEvent>) {
        let _ = rows;
        todo!()
    }
}

/// A transcript item's stable identity: its saved row's `(created_at, id)`, the web's
/// display order. The shell's transcript cursor holds one, so the cursor stays on its item
/// when rows load above it or a turn refolds.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ItemKey {
    pub created_at_ms: i64,
    pub id: EventId,
}

/// One folded turn. Shared by `Arc` so the shell can cache each turn's wrapped lines by
/// pointer and width: an unchanged turn is never laid out again.
#[derive(Debug, Clone, PartialEq)]
pub struct Turn {
    /// The fold's items for this turn's events, in display order.
    pub items: Vec<TranscriptItem>,
    /// One key per item, in the same order, from the event log's `created_at` index.
    pub keys: Vec<ItemKey>,
    /// Holds the session's last compaction boundary or is before it: the web folds such
    /// turns behind a reveal control (transcript-compaction-fold).
    pub compacted: bool,
}

#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
struct TurnSpan {
    /// `EventLog` positions, half open.
    start: usize,
    end: usize,
    folded: Arc<Turn>,
}

/// The folded transcript of one followed session, kept current by the store as deltas land.
#[derive(Debug, Default)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct TranscriptCache {
    spans: Vec<TurnSpan>,
    turns: Vec<Arc<Turn>>,
    /// Pending approvals, oldest first. An approval can wait with no event linked to it (a
    /// subagent's call is saved only when it finishes), so this list is apart from the turns.
    pending_approvals: Vec<Approval>,
    /// Pending queued rows without a saved event of the same id (S8 section 3), oldest first.
    queued: Vec<QueuedMessage>,
}

/// Which session rows changed in one delta.
#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum TranscriptChange<'a> {
    /// Rows inserted, updated, or removed at these log positions (after the change).
    Events { positions: &'a [usize] },
    /// Approval rows changed; the turns holding these tool calls refold.
    Approvals { tool_use_ids: &'a [String] },
    /// Queued rows changed; only the queued list is rebuilt.
    Queued,
    /// A `Partial` or `Replace` delta: repartition and refold everything once.
    Rebuild,
}

impl TranscriptCache {
    pub(crate) fn turns(&self) -> &[Arc<Turn>] {
        &self.turns
    }

    pub(crate) fn pending_approvals(&self) -> &[Approval] {
        &self.pending_approvals
    }

    pub(crate) fn queued(&self) -> &[QueuedMessage] {
        &self.queued
    }

    /// Applies one change. The only writer of the cache; called by the store right after it
    /// applied the delta that caused the change, so a view never sees rows and turns disagree.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn update(
        &mut self,
        change: TranscriptChange<'_>,
        log: &EventLog,
        approvals: &[Approval],
        queued: &[QueuedMessage],
    ) {
        // TODO:
        // Rebuild: partition(log) then fold each span.
        // Events{positions}: find each position's span by binary search on `start`.
        //   If every position is >= the last span's start and none is a new turn boundary
        //   whose events reference calls before it, refold only the last span (the live case).
        //   A new real root user message at the end opens a new span.
        //   Anything else (a backdated insert, a reference across spans): shift span bounds by
        //   the insert/remove count and refold the touched spans, merging spans when a
        //   reference now crosses a boundary.
        // Approvals{tool_use_ids}: map each id to the span holding its tool call and refold
        //   those spans; rebuild pending_approvals (O(approvals), small).
        // Queued: rebuild `queued`, hiding rows whose id is in the log.
        // Refold one span = transcript::fold(FoldInput { events: &log.rows()[start..end],
        //   approvals, queued: &[], artifacts: &[] (slice B), live: None, session: None }).items.
        let _ = (change, log, approvals, queued, &mut self.spans);
        todo!()
    }
}

/// Splits the log at turn boundaries that no reference crosses.
///
/// A boundary is a real root user message (not a synthetic skill prompt, a local command,
/// or an interrupt marker: transcript-current-turn). It is kept only if no event at or after
/// it names, by `tool_result_for_id` or `parent_tool_use_id`, a call that sits before it, so
/// every turn is closed under the fold's joins and folding it alone equals folding it in
/// place.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
fn partition(log: &EventLog) -> Vec<(usize, usize)> {
    // TODO: one pass recording each call id's position, then one backward pass computing,
    // for each candidate boundary, the minimum referenced call position at or after it.
    let _ = log;
    todo!()
}

// TODO(tests): the differential test of ADR 0011 over the transcript-parity fixtures and the
// private corpus: fold(whole) equals the concatenated turns of TranscriptCache built in one
// Rebuild, and equals the turns after feeding the same events as shuffled delta splits
// (Partial, then UpToDate inserts in random order). Plus: a result for an earlier turn's call
// merges the spans, and a backdated insert moves no ItemKey of an unchanged item.
