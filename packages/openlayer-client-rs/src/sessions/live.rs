//! In-progress text from the session's durable stream (ADR-37, stage two): the pure block
//! state. The reader that feeds it is `driver::read_live`.
//!
//! The stream is best effort: it expires after an hour, stops at the daemon's first failed
//! append, and is refilled through the API (S8 section 2). Nothing here is the source of truth.
//!
//! Growth is bounded: a block leaves when its saved row arrives on
//! the events shape (`handoff`) or when a newer saved row passes it (`suppress_passed`), the
//! key index leaves with it, and at most `MAX_LIVE_BLOCKS` are held. A delta appends to its
//! block in place; nothing republishes a copy of the text.

use std::collections::{BTreeMap, HashMap};
use std::time::Instant;

use serde::Deserialize;
use serde_json::Value;

use crate::domain::{EventId, SessionId};
use crate::error::LiveFault;

/// Blocks held at most. A daemon that never saves its blocks cannot grow memory past this;
/// the oldest finished block goes first.
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) const MAX_LIVE_BLOCKS: usize = 64;

/// Deltas held at most behind a missing `delta_seq`. Past this the reader reports
/// `LiveFault::Gap` and re-hydrates, so a lost delta cannot grow memory (ADR 0011).
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) const MAX_HELD_DELTAS: usize = 1_024;

/// Stream `conversation_event` rows remembered at most while their saved row is awaited.
const MAX_UNSAVED_EVENTS: usize = 1_024;

/// The durable stream of one session, relative to the sync origin. The driver's reader
/// long-polls it, and the HEAD liveness probe asks it.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) fn stream_path(session: &SessionId) -> String {
    format!("streams/sessions/{session}")
}

/// The reader's state as the session's health line shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LiveStatus {
    /// Waiting for the events shape to be live first (ADR-44: hydrating in parallel halves the
    /// bandwidth of both).
    Waiting,
    Hydrating,
    Live,
    /// Reconnecting with backoff; never confused with `Gone`.
    Retrying {
        attempt: u32,
        since: Instant,
        fault: LiveFault,
    },
    /// The stream expired (404 on a read or on the 30 s liveness HEAD); re-hydrating.
    Gone {
        since: Instant,
    },
    /// 401: parked until a new credential.
    WaitingForSignIn,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub struct LiveText {
    /// Blocks in stream order, keyed by the `conversation_event_id` their saved row will use.
    pub blocks: Vec<LiveBlock>,
    /// When the stream reply behind this text arrived, so the shell can time it to the screen.
    pub received_at: Option<Instant>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveBlock {
    pub conversation_event_id: EventId,
    pub kind: LiveBlockKind,
    /// The deltas released so far, in `delta_seq` order.
    pub text: String,
    /// `text_block_stop` or `thinking_block_stop` arrived; the saved row is next.
    pub finished: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveBlockKind {
    Text,
    Thinking,
}

/// One Durable State change as the daemon appends it: `{type, key, value, headers}`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) struct StreamValue {
    #[serde(rename = "type")]
    kind: String,
    key: String,
    #[serde(default)]
    value: Option<Value>,
    headers: ChangeHeaders,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
struct ChangeHeaders {
    operation: String,
}

/// The fields of a block row or a `conversation_event` row this state reads.
#[derive(Deserialize)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
struct BlockValue {
    conversation_event_id: EventId,
    #[serde(default)]
    message_seq: i64,
    #[serde(default)]
    timestamp: i64,
    #[serde(default)]
    block_seq: i64,
    delta_seq: Option<u64>,
    #[serde(default)]
    content: String,
}

/// A place on the stream's timeline, compared as the web's `compareStreamTimelinePosition`:
/// `message_seq`, then `timestamp`, then the event id.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct StreamPosition {
    message_seq: i64,
    timestamp: i64,
    id: EventId,
}

impl From<&BlockValue> for StreamPosition {
    fn from(value: &BlockValue) -> Self {
        Self {
            message_seq: value.message_seq,
            timestamp: value.timestamp,
            id: value.conversation_event_id.clone(),
        }
    }
}

/// What a block needs beyond its public text: where it sorts, the stream keys that fed it, and
/// the deltas waiting behind a missing `delta_seq`.
#[derive(Debug)]
struct BlockState {
    /// The web's display order: `(message_seq, block_seq)`, then the id.
    order: (i64, i64),
    /// Where its start sits on the stream, for suppression.
    position: StreamPosition,
    keys: Vec<String>,
    next_delta_seq: u64,
    held: BTreeMap<u64, String>,
}

/// `LiveText` plus the stream keys behind each block, because a `delete` names the
/// stream row's key, not the block's `conversation_event_id`.
#[derive(Debug, Default)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) struct LiveTextState {
    pub(crate) text: LiveText,
    block_of_key: HashMap<String, EventId>,
    states: HashMap<EventId, BlockState>,
    /// Stream positions of `conversation_event` rows whose saved row has not been seen yet.
    unsaved_events: HashMap<EventId, StreamPosition>,
    /// The newest stream position whose saved row has been seen: every unsaved block before
    /// it will never be saved (stream-handoff-suppression).
    newest_saved: Option<StreamPosition>,
}

#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
impl LiveTextState {
    /// The saved row for `event` arrived on the events shape: its live block leaves, with
    /// its key index entries (in-progress-text-blocks rule).
    pub(crate) fn handoff(&mut self, event: &str) -> bool {
        self.saw_saved(event);
        self.remove_block(event)
    }

    /// Drops every block whose saved row exists, or that a newer saved row has passed and so
    /// will never be saved itself (stream-handoff-suppression rule,
    /// `streamingHandoffSuppression.ts`). The store calls it after each events delta and each
    /// stream reply, since either can arrive first.
    pub(crate) fn suppress_passed(&mut self, is_saved: impl Fn(&str) -> bool) -> bool {
        let saved: Vec<EventId> = self
            .unsaved_events
            .keys()
            .filter(|id| is_saved(id))
            .cloned()
            .collect();
        for id in &saved {
            self.saw_saved(id);
        }
        let passed: Vec<EventId> = self
            .states
            .iter()
            .filter(|(id, state)| {
                is_saved(id)
                    || self
                        .newest_saved
                        .as_ref()
                        .is_some_and(|n| state.position < *n)
            })
            .map(|(id, _)| id.clone())
            .collect();
        let mut changed = false;
        for id in passed {
            changed |= self.remove_block(&id);
        }
        changed
    }

    /// Applies one change; returns whether `text` changed. `Err(Gap)` when a block held more
    /// than `MAX_HELD_DELTAS` deltas behind a missing one: the reader re-hydrates.
    pub(crate) fn apply(&mut self, change: StreamValue) -> Result<bool, LiveFault> {
        let (kind, part) = match change.kind.as_str() {
            "conversation_event" => {
                if change.headers.operation != "delete"
                    && let Some(value) = change.value.and_then(parse)
                {
                    self.saw_unsaved(&value);
                }
                return Ok(false);
            }
            "text_block_start" => (LiveBlockKind::Text, Part::Start),
            "text_delta" => (LiveBlockKind::Text, Part::Delta),
            "text_block_stop" => (LiveBlockKind::Text, Part::Stop),
            "thinking_block_start" => (LiveBlockKind::Thinking, Part::Start),
            "thinking_delta" => (LiveBlockKind::Thinking, Part::Delta),
            "thinking_block_stop" => (LiveBlockKind::Thinking, Part::Stop),
            // Message markers carry no text.
            _ => return Ok(false),
        };
        if change.headers.operation == "delete" {
            // The daemon deletes every row of a block it discards, so the first one removes it.
            let Some(id) = self.block_of_key.get(&change.key).cloned() else {
                return Ok(false);
            };
            return Ok(self.remove_block(&id));
        }
        if self.block_of_key.contains_key(&change.key) {
            return Ok(false);
        }
        let Some(value) = change.value.and_then(parse) else {
            return Ok(false);
        };
        let id = value.conversation_event_id.clone();
        let created = !self.states.contains_key(&id);
        if created {
            self.insert_block(&value, kind);
        }
        self.block_of_key.insert(change.key.clone(), id.clone());
        let Some(index) = self
            .text
            .blocks
            .iter()
            .position(|block| block.conversation_event_id == id)
        else {
            return Ok(created);
        };
        let block = &mut self.text.blocks[index];
        let Some(state) = self.states.get_mut(&id) else {
            return Ok(created);
        };
        state.keys.push(change.key);
        match part {
            Part::Start => {
                state.position = StreamPosition::from(&value);
                Ok(created)
            }
            Part::Stop => {
                block.finished = true;
                Ok(true)
            }
            Part::Delta => {
                let Some(delta_seq) = value.delta_seq else {
                    return Ok(created);
                };
                if delta_seq < state.next_delta_seq || state.held.contains_key(&delta_seq) {
                    return Ok(created);
                }
                state.held.insert(delta_seq, value.content);
                if state.held.len() > MAX_HELD_DELTAS {
                    state.held.clear();
                    return Err(LiveFault::Gap);
                }
                let mut released = false;
                while let Some(content) = state.held.remove(&state.next_delta_seq) {
                    block.text.push_str(&content);
                    state.next_delta_seq += 1;
                    released = true;
                }
                Ok(created || released)
            }
        }
    }

    /// Adds an empty block at its place in the web's order, making room under the cap by
    /// dropping the oldest finished block, else the oldest.
    fn insert_block(&mut self, value: &BlockValue, kind: LiveBlockKind) {
        if self.text.blocks.len() >= MAX_LIVE_BLOCKS {
            let oldest = self
                .text
                .blocks
                .iter()
                .find(|block| block.finished)
                .or(self.text.blocks.first())
                .map(|block| block.conversation_event_id.clone());
            if let Some(oldest) = oldest {
                self.remove_block(&oldest);
            }
        }
        let id = &value.conversation_event_id;
        let order = (value.message_seq, value.block_seq);
        let at = self.text.blocks.partition_point(|block| {
            self.states
                .get(&block.conversation_event_id)
                .is_some_and(|state| (state.order, &block.conversation_event_id) < (order, id))
        });
        self.text.blocks.insert(
            at,
            LiveBlock {
                conversation_event_id: id.clone(),
                kind,
                text: String::new(),
                finished: false,
            },
        );
        self.states.insert(
            id.clone(),
            BlockState {
                order,
                position: StreamPosition::from(value),
                keys: Vec::new(),
                next_delta_seq: 0,
                held: BTreeMap::new(),
            },
        );
    }

    fn remove_block(&mut self, id: &str) -> bool {
        let Some(state) = self.states.remove(id) else {
            return false;
        };
        for key in state.keys {
            self.block_of_key.remove(&key);
        }
        self.text
            .blocks
            .retain(|block| block.conversation_event_id != id);
        true
    }

    fn saw_unsaved(&mut self, value: &BlockValue) {
        if self.unsaved_events.len() >= MAX_UNSAVED_EVENTS {
            // A row the events shape never delivers would otherwise stay forever; the oldest
            // is the least likely to pass a live block.
            let oldest = self.unsaved_events.values().min().map(|p| p.id.clone());
            if let Some(oldest) = oldest {
                self.unsaved_events.remove(&oldest);
            }
        }
        self.unsaved_events.insert(
            value.conversation_event_id.clone(),
            StreamPosition::from(value),
        );
    }

    fn saw_saved(&mut self, event: &str) {
        if let Some(position) = self.unsaved_events.remove(event)
            && self.newest_saved.as_ref().is_none_or(|n| position > *n)
        {
            self.newest_saved = Some(position);
        }
    }
}

fn parse(value: Value) -> Option<BlockValue> {
    serde_json::from_value(value).ok()
}

#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
enum Part {
    Start,
    Delta,
    Stop,
}

#[cfg(test)]
#[allow(
    clippy::disallowed_macros,
    reason = "test fixtures build rows and wire values as JSON"
)]
mod tests {
    use serde_json::json;

    use super::*;

    const BLOCK: &str = "01a27114-cad0-7903-89d0-cd20a6879419";
    const OTHER: &str = "01a27114-cad0-7903-89d0-cd20a687941a";

    /// A wire value as `stream-producer.service.ts` appends it, at message 0 and block 0
    /// unless `fields` says otherwise.
    fn row(kind: &str, key: &str, block: &str, fields: &Value) -> Value {
        let mut value = json!({"id": key, "session_id": "s1", "message_seq": 0, "timestamp": 1,
            "type": kind, "block_seq": 0, "conversation_event_id": block});
        for (name, field) in fields.as_object().into_iter().flatten() {
            value[name] = field.clone();
        }
        json!({"type": kind, "key": key, "value": value,
            "headers": {"operation": "insert", "timestamp": "2026-12-13T20:25:20.512Z"}})
    }

    fn insert(kind: &str, key: &str, block: &str) -> Value {
        row(kind, key, block, &json!({}))
    }

    fn delta(kind: &str, key: &str, block: &str, seq: u64, content: &str) -> Value {
        row(
            kind,
            key,
            block,
            &json!({"delta_seq": seq, "content": content}),
        )
    }

    fn delete(kind: &str, key: &str) -> Value {
        json!({"type": kind, "key": key,
            "headers": {"operation": "delete", "timestamp": "2026-12-13T20:25:21.000Z"}})
    }

    fn apply(state: &mut LiveTextState, value: Value) -> Result<bool, LiveFault> {
        state.apply(serde_json::from_value(value).unwrap())
    }

    fn apply_all(values: Vec<Value>) -> LiveTextState {
        let mut state = LiveTextState::default();
        for value in values {
            apply(&mut state, value).unwrap();
        }
        state
    }

    fn texts(state: &LiveTextState) -> Vec<(&str, &str)> {
        state
            .text
            .blocks
            .iter()
            .map(|b| (b.conversation_event_id.as_str(), b.text.as_str()))
            .collect()
    }

    #[test]
    fn text_and_thinking_blocks_build_up_from_deltas_in_stream_order() {
        // Given a thinking block that finishes, then a text block still typing, with message markers
        let text = apply_all(vec![
            json!({"type": "message_start", "key": "m1", "value": {"id": "m1", "session_id": "s1",
                "message_seq": 0, "timestamp": 1, "type": "message_start"}, "headers": {"operation": "insert"}}),
            insert("thinking_block_start", "k1", OTHER),
            delta("thinking_delta", "k2", OTHER, 0, "Let me "),
            delta("thinking_delta", "k3", OTHER, 1, "look."),
            insert("thinking_block_stop", "k4", OTHER),
            row("text_block_start", "k5", BLOCK, &json!({"block_seq": 1})),
            row("text_delta", "k6", BLOCK, &json!({"block_seq": 1, "delta_seq": 0, "content": "Hel"})),
            row("text_delta", "k7", BLOCK, &json!({"block_seq": 1, "delta_seq": 1, "content": "lo"})),
        ])
        .text;
        // Then both blocks show, thinking first, and only the stopped one is finished
        assert_eq!(
            text.blocks,
            vec![
                LiveBlock {
                    conversation_event_id: OTHER.into(),
                    kind: LiveBlockKind::Thinking,
                    text: "Let me look.".into(),
                    finished: true,
                },
                LiveBlock {
                    conversation_event_id: BLOCK.into(),
                    kind: LiveBlockKind::Text,
                    text: "Hello".into(),
                    finished: false,
                },
            ]
        );
    }

    #[test]
    fn a_hydrated_conversation_event_and_a_replayed_delta_add_nothing() {
        // Given a hydrated saved row (message_seq -1), a delta, and the same delta key again
        let text = apply_all(vec![
            json!({"type": "conversation_event", "key": BLOCK, "headers": {"operation": "insert"},
                "value": {"id": BLOCK, "conversation_event_id": BLOCK, "message_seq": -1,
                    "event_type": "message", "role": "user", "content": "saved"}}),
            delta("text_delta", "k1", OTHER, 0, "once"),
            delta("text_delta", "k1", OTHER, 0, "once"),
        ])
        .text;
        // Then only the live block exists and the delta counts once
        assert_eq!(text.blocks.len(), 1);
        assert_eq!(text.blocks[0].text, "once");
    }

    #[test]
    fn deleting_a_discarded_blocks_rows_removes_the_block() {
        // Given two blocks, then the daemon discards the first: deletes for its start and delta keys
        let text = apply_all(vec![
            insert("text_block_start", "k1", BLOCK),
            delta("text_delta", "k2", BLOCK, 0, "draft"),
            insert("text_block_start", "k3", OTHER),
            delete("text_block_start", "k1"),
            delete("text_delta", "k2"),
        ])
        .text;
        // Then only the second block is left
        assert_eq!(text.blocks.len(), 1);
        assert_eq!(text.blocks[0].conversation_event_id, OTHER);
    }

    #[test]
    fn out_of_order_deltas_release_in_delta_seq_order_and_a_gap_stalls() {
        // Given a block whose deltas arrive as 2, 0, then 1
        let mut state = apply_all(vec![insert("text_block_start", "k0", BLOCK)]);
        // When 2 arrives, it waits behind the missing 0
        assert_eq!(
            apply(&mut state, delta("text_delta", "k3", BLOCK, 2, "c")),
            Ok(false)
        );
        assert_eq!(texts(&state), [(BLOCK, "")]);
        // When 0 arrives, it is released alone and 2 still waits behind 1
        assert_eq!(
            apply(&mut state, delta("text_delta", "k1", BLOCK, 0, "a")),
            Ok(true)
        );
        assert_eq!(texts(&state), [(BLOCK, "a")]);
        // When 1 arrives, both release in order
        assert_eq!(
            apply(&mut state, delta("text_delta", "k2", BLOCK, 1, "b")),
            Ok(true)
        );
        assert_eq!(texts(&state), [(BLOCK, "abc")]);
        // And a replayed delta_seq under a new key adds nothing
        assert_eq!(
            apply(&mut state, delta("text_delta", "k9", BLOCK, 1, "b")),
            Ok(false)
        );
        assert_eq!(texts(&state), [(BLOCK, "abc")]);
    }

    #[test]
    fn more_held_deltas_than_the_cap_report_a_gap() {
        // Given a block whose delta 0 never arrives and the cap of later ones waiting
        let mut state = LiveTextState::default();
        for seq in 1..=MAX_HELD_DELTAS as u64 {
            let held = apply(
                &mut state,
                delta("text_delta", &format!("k{seq}"), BLOCK, seq, "x"),
            );
            assert!(held.is_ok(), "delta {seq} is held");
        }
        assert_eq!(texts(&state), [(BLOCK, "")]);
        // When one more arrives
        let next = MAX_HELD_DELTAS as u64 + 1;
        let fault = apply(&mut state, delta("text_delta", "over", BLOCK, next, "x"));
        // Then the reader is told to re-hydrate
        assert_eq!(fault, Err(LiveFault::Gap));
    }

    #[test]
    fn blocks_keep_the_webs_message_then_block_order_whatever_the_arrival() {
        // Given block 1 of message 0 arriving before block 0 of the same message
        let state = apply_all(vec![
            row("text_block_start", "k1", BLOCK, &json!({"block_seq": 1})),
            row(
                "thinking_block_start",
                "k2",
                OTHER,
                &json!({"block_seq": 0}),
            ),
        ]);
        // Then block 0 shows first
        assert_eq!(texts(&state), [(OTHER, ""), (BLOCK, "")]);
    }

    #[test]
    fn past_the_cap_the_oldest_finished_block_leaves_with_its_keys() {
        // Given the cap of blocks, the second one finished
        let id = |n: usize| format!("block-{n:03}");
        let mut values = Vec::new();
        for n in 0..MAX_LIVE_BLOCKS {
            values.push(row(
                "text_block_start",
                &format!("s{n}"),
                &id(n),
                &json!({"block_seq": n}),
            ));
        }
        values.push(row(
            "text_block_stop",
            "stop1",
            &id(1),
            &json!({"block_seq": 1}),
        ));
        let mut state = apply_all(values);
        // When one more block starts
        let next = MAX_LIVE_BLOCKS;
        apply(
            &mut state,
            row(
                "text_block_start",
                "new",
                &id(next),
                &json!({"block_seq": next}),
            ),
        )
        .unwrap();
        // Then the finished block left, not the oldest, and its keys left the index
        assert_eq!(state.text.blocks.len(), MAX_LIVE_BLOCKS);
        assert!(
            state
                .text
                .blocks
                .iter()
                .all(|b| b.conversation_event_id != id(1))
        );
        assert_eq!(state.text.blocks[0].conversation_event_id, id(0));
        assert!(
            !state.block_of_key.contains_key("s1") && !state.block_of_key.contains_key("stop1")
        );
        assert_eq!(state.block_of_key.len(), MAX_LIVE_BLOCKS);
    }

    #[test]
    fn a_saved_row_hands_its_block_off_with_its_keys() {
        // Given two blocks
        let mut state = apply_all(vec![
            delta("text_delta", "k1", BLOCK, 0, "done"),
            row(
                "text_delta",
                "k2",
                OTHER,
                &json!({"block_seq": 1, "delta_seq": 0, "content": "typing"}),
            ),
        ]);
        // When the first block's saved row arrives
        assert!(state.handoff(BLOCK));
        // Then only the second block is left, and a row for an unknown block changes nothing
        assert_eq!(texts(&state), [(OTHER, "typing")]);
        assert!(!state.block_of_key.contains_key("k1"));
        assert!(!state.handoff(BLOCK));
    }

    #[test]
    fn a_newer_saved_row_suppresses_the_blocks_it_passed() {
        // Given a block in message 1, one in message 3, and the stream's copy of a saved row
        // in message 2, all before that row reaches the events shape
        let saved_row = "01a27114-cad0-7903-89d0-cd20a6879420";
        let mut state = apply_all(vec![
            row("text_block_start", "k1", BLOCK, &json!({"message_seq": 1})),
            row(
                "conversation_event",
                saved_row,
                saved_row,
                &json!({"message_seq": 2}),
            ),
            row("text_block_start", "k3", OTHER, &json!({"message_seq": 3})),
        ]);
        // When nothing is saved yet, nothing is suppressed
        assert!(!state.suppress_passed(|_| false));
        // When the row is saved
        assert!(state.suppress_passed(|id| id == saved_row));
        // Then the passed block leaves and the newer one stays
        assert_eq!(texts(&state), [(OTHER, "")]);
    }

    #[test]
    fn a_hydrated_saved_row_does_not_suppress_live_blocks() {
        // Given a saved row replayed by hydration (message_seq -1) and a live block
        let hydrated = "01a27114-cad0-7903-89d0-cd20a6879420";
        let mut state = apply_all(vec![
            row(
                "conversation_event",
                hydrated,
                hydrated,
                &json!({"message_seq": -1, "timestamp": 9}),
            ),
            insert("text_block_start", "k1", BLOCK),
        ]);
        // When the hydrated row is known saved
        assert!(!state.suppress_passed(|id| id == hydrated));
        // Then the live block stays
        assert_eq!(texts(&state), [(BLOCK, "")]);
    }

    #[test]
    fn a_late_delta_for_a_saved_block_does_not_bring_it_back() {
        // Given a block handed off, then a delta for it that the stream delivered late
        let mut state = apply_all(vec![delta("text_delta", "k1", BLOCK, 0, "Hel")]);
        state.handoff(BLOCK);
        apply(&mut state, delta("text_delta", "k2", BLOCK, 1, "lo")).unwrap();
        // When the store suppresses after the reply
        state.suppress_passed(|id| id == BLOCK);
        // Then the block stays gone
        assert!(state.text.blocks.is_empty());
    }
}
