//! The transcript, folded one turn at a time so a change costs the size of its turn, not the
//! session (live update 100 ms on a 1,500-event session, ADR 0005).
//!
//! The carried-over `transcript::fold` stays the reference: each turn is folded by calling it
//! on that turn's contiguous slice of events. A differential test folds every corpus session
//! whole and by turns and expects equal items, so the parity goldens keep checking both.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use super::transcript::{self, FoldInput, TranscriptItem, is_synthetic_skill_prompt};
use crate::domain::{
    Approval, ApprovalStatus, ConversationEvent, EventId, EventType, QueuedMessage,
    QueuedMessageStatus, Role,
};

/// One session's saved events in the web's display order, `(created_at, id)`.
///
/// A sorted `Vec` so a turn is a contiguous slice the fold reads in place. Appends, the live
/// case, are O(1); an out-of-order insert shifts the tail, which happens during a first load
/// (sorted once per partial delta instead) and on rare backdated rows.
#[derive(Debug, Default)]
pub(crate) struct EventLog {
    rows: Vec<ConversationEvent>,
    /// `created_at` by id, so an update or delete finds its row by binary search.
    created_at: HashMap<EventId, i64>,
}

fn display_order(row: &ConversationEvent, created_at_ms: i64, id: &str) -> Ordering {
    (row.created_at_ms, row.id.as_str()).cmp(&(created_at_ms, id))
}

impl EventLog {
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

    /// The row's position, for a `TranscriptChange::Events` built after a batch of upserts.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn position(&self, id: &str) -> Option<usize> {
        let created_at_ms = *self.created_at.get(id)?;
        self.rows
            .binary_search_by(|row| display_order(row, created_at_ms, id))
            .ok()
    }

    /// Inserts or replaces; returns the row's position.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn upsert(&mut self, row: ConversationEvent) -> usize {
        if self
            .created_at
            .get(&row.id)
            .is_some_and(|&at| at != row.created_at_ms)
        {
            self.remove(&row.id);
        }
        match self
            .rows
            .binary_search_by(|old| display_order(old, row.created_at_ms, &row.id))
        {
            Ok(position) => {
                self.rows[position] = row;
                position
            }
            Err(position) => {
                self.created_at.insert(row.id.clone(), row.created_at_ms);
                self.rows.insert(position, row);
                position
            }
        }
    }

    /// Removes by id; returns the position it held.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn remove(&mut self, id: &str) -> Option<usize> {
        let position = self.position(id)?;
        self.rows.remove(position);
        self.created_at.remove(id);
        Some(position)
    }

    /// Bulk load for `Partial` and `Replace` deltas: extend, then one sort. A row whose id is
    /// already held replaces it, so overlapping snapshot chunks cannot duplicate a row.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn extend_and_sort(&mut self, rows: Vec<ConversationEvent>) {
        let incoming: HashMap<EventId, ConversationEvent> =
            rows.into_iter().map(|row| (row.id.clone(), row)).collect();
        self.rows.retain(|row| !incoming.contains_key(&row.id));
        self.rows.extend(incoming.into_values());
        self.rows
            .sort_unstable_by(|a, b| display_order(a, b.created_at_ms, &b.id));
        self.created_at = self
            .rows
            .iter()
            .map(|row| (row.id.clone(), row.created_at_ms))
            .collect();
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

/// A turn's place in the log, plus what tells whether its fold can be kept after a change.
#[derive(Debug)]
struct TurnSpan {
    /// `EventLog` positions, half open.
    start: usize,
    end: usize,
    first: EventId,
    last: EventId,
    /// Holds a compaction boundary.
    compaction: bool,
}

/// The folded transcript of one followed session, kept current by the store as deltas land.
#[derive(Debug, Default)]
pub(crate) struct TranscriptCache {
    /// `spans[i]` is where `turns[i]` sits in the log.
    spans: Vec<TurnSpan>,
    turns: Vec<Arc<Turn>>,
    /// Pending approvals, oldest first. An approval can wait with no event linked to it (a
    /// subagent's call is saved only when it finishes), so this list is apart from the turns.
    pending_approvals: Vec<Approval>,
    /// Pending queued rows without a saved event of the same id (S8 section 3), oldest first.
    queued: Vec<QueuedMessage>,
}

/// Which session rows changed in one delta.
#[derive(Debug, Clone, Copy)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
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
    ///
    /// The log is repartitioned on every events change (one linear pass, no fold). A turn is
    /// refolded only when its span holds a changed position or no longer has the rows it had;
    /// every other turn keeps its `Arc`, so the shell's per-turn layout cache stays valid.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn update(
        &mut self,
        change: TranscriptChange<'_>,
        log: &EventLog,
        approvals: &[Approval],
        queued: &[QueuedMessage],
    ) {
        // Both lists are small and an events change can hide a queued row, so they are rebuilt
        // on every change instead of tracking which change touches them.
        self.queued = queued
            .iter()
            .filter(|m| m.status == QueuedMessageStatus::Pending && !log.contains(&m.id))
            .cloned()
            .collect();
        self.queued.sort_by_key(|m| m.created_at_ms);
        self.pending_approvals = approvals
            .iter()
            .filter(|a| a.status == ApprovalStatus::Pending)
            .cloned()
            .collect();
        self.pending_approvals
            .sort_by(|a, b| (a.created_at_ms, &a.id).cmp(&(b.created_at_ms, &b.id)));

        match change {
            TranscriptChange::Queued => {}
            TranscriptChange::Events { positions } => self.refold(log, approvals, Some(positions)),
            TranscriptChange::Approvals { tool_use_ids } => {
                let ids: HashSet<&str> = tool_use_ids.iter().map(String::as_str).collect();
                let positions: Vec<usize> = log
                    .rows()
                    .iter()
                    .enumerate()
                    .filter(|(_, row)| {
                        row.tool_call_id
                            .as_deref()
                            .is_some_and(|id| ids.contains(id))
                    })
                    .map(|(position, _)| position)
                    .collect();
                self.refold(log, approvals, Some(&positions));
            }
            TranscriptChange::Rebuild => self.refold(log, approvals, None),
        }
    }

    /// `changed: None` refolds every turn and keeps an old `Arc` only where the fold is equal.
    fn refold(&mut self, log: &EventLog, approvals: &[Approval], changed: Option<&[usize]>) {
        let rows = log.rows();
        let old_spans = std::mem::take(&mut self.spans);
        let old_turns = std::mem::take(&mut self.turns);
        let old_by_first: HashMap<&str, usize> = old_spans
            .iter()
            .enumerate()
            .map(|(index, span)| (span.first.as_str(), index))
            .collect();

        for (start, end) in partition(log) {
            let slice = &rows[start..end];
            let (first, last) = (&slice[0], &slice[slice.len() - 1]);
            let old = old_by_first
                .get(first.id.as_str())
                .copied()
                .filter(|&index| {
                    let span = &old_spans[index];
                    span.end - span.start == slice.len() && span.last == last.id
                });
            let untouched = changed.is_some_and(|positions| {
                !positions
                    .iter()
                    .any(|&position| (start..end).contains(&position))
            });
            let (turn, compaction) = match old {
                Some(index) if untouched => {
                    (Arc::clone(&old_turns[index]), old_spans[index].compaction)
                }
                _ => {
                    let (folded, compaction) = fold_turn(slice, approvals);
                    match old {
                        Some(index)
                            if old_turns[index].items == folded.items
                                && old_turns[index].keys == folded.keys =>
                        {
                            (Arc::clone(&old_turns[index]), compaction)
                        }
                        _ => (Arc::new(folded), compaction),
                    }
                }
            };
            self.spans.push(TurnSpan {
                start,
                end,
                first: first.id.clone(),
                last: last.id.clone(),
                compaction,
            });
            self.turns.push(turn);
        }

        let last_compaction = self.spans.iter().rposition(|span| span.compaction);
        for (index, turn) in self.turns.iter_mut().enumerate() {
            let compacted = last_compaction.is_some_and(|last| index <= last);
            if turn.compacted != compacted {
                *turn = Arc::new(Turn {
                    compacted,
                    ..Turn::clone(turn)
                });
            }
        }
    }
}

/// Folds one turn's rows with the carried fold. Returns the turn, its `compacted` flag still
/// unset, and whether it holds a compaction boundary.
fn fold_turn(rows: &[ConversationEvent], approvals: &[Approval]) -> (Turn, bool) {
    let items = transcript::fold(
        FoldInput {
            session: None,
            events: rows,
            queued: &[],
            approvals,
            artifacts: &[],
            live: None,
        },
        0,
    )
    .items;
    // The fold keeps the log's order and drops rows, so its items are a subsequence of `rows`.
    let mut rest = rows.iter();
    let mut compaction = false;
    let keys = items
        .iter()
        .map(|item| {
            let id = item_id(item);
            let row = rest
                .find(|row| row.id == *id)
                .expect("every folded item comes from a row of its turn, in order");
            // The fold drops `system` rows other than compaction boundaries.
            compaction |= matches!(item, TranscriptItem::System { .. })
                && row.event_type == EventType::System;
            ItemKey {
                created_at_ms: row.created_at_ms,
                id: id.clone(),
            }
        })
        .collect();
    (
        Turn {
            items,
            keys,
            compacted: false,
        },
        compaction,
    )
}

fn item_id(item: &TranscriptItem) -> &EventId {
    match item {
        TranscriptItem::User { id, .. }
        | TranscriptItem::Assistant { id, .. }
        | TranscriptItem::Thinking { id, .. }
        | TranscriptItem::System { id, .. } => id,
        TranscriptItem::Tool(call) => &call.id,
    }
}

/// The web's `getLatestRealRootUserMessage` test: a user message at the root that the user
/// typed, not a skill prompt, local command output, or interrupt marker (`isForkExcludedMessage`,
/// the same rule as `fork::injected`).
fn is_real_root_user_message(row: &ConversationEvent) -> bool {
    row.event_type == EventType::Message
        && row.role == Role::User
        && row.parent_tool_use_id.is_none()
        && !row.content.as_deref().is_some_and(|text| {
            text.trim_start().starts_with("<local-command-stdout>")
                || is_synthetic_skill_prompt(Some(text))
                || text.to_lowercase().contains("request interrupted by user")
        })
}

/// Splits the log at turn boundaries that no reference crosses.
///
/// A boundary is a real root user message (not a synthetic skill prompt, a local command,
/// or an interrupt marker: transcript-current-turn). It is kept only if no reference crosses
/// it: every row naming a call id (`tool_call_id`, `tool_result_for_id`,
/// `parent_tool_use_id`) sits on the same side, so every turn is closed under the fold's
/// joins and folding it alone equals folding it in place.
fn partition(log: &EventLog) -> Vec<(usize, usize)> {
    let rows = log.rows();
    if rows.is_empty() {
        return Vec::new();
    }
    let mut reach: HashMap<&str, (usize, usize)> = HashMap::new();
    for (position, row) in rows.iter().enumerate() {
        let ids = [
            &row.tool_call_id,
            &row.tool_result_for_id,
            &row.parent_tool_use_id,
        ];
        for id in ids.into_iter().filter_map(|id| id.as_deref()) {
            if id.is_empty() {
                continue;
            }
            let span = reach.entry(id).or_insert((position, position));
            span.1 = position;
        }
    }
    // The furthest position any call id first named at `p` reaches.
    let mut furthest = vec![0; rows.len()];
    for (first, last) in reach.into_values() {
        furthest[first] = furthest[first].max(last);
    }

    let mut spans = Vec::new();
    let mut start = 0;
    let mut open_until = 0;
    for (position, row) in rows.iter().enumerate() {
        if position > start && open_until < position && is_real_root_user_message(row) {
            spans.push((start, position));
            start = position;
        }
        open_until = open_until.max(furthest[position]);
    }
    spans.push((start, rows.len()));
    spans
}

#[cfg(test)]
mod tests;
