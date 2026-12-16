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

use std::collections::HashMap;
use std::time::Instant;

use serde::Deserialize;
use serde_json::Value;

use crate::domain::{EventId, SessionId};
use crate::error::LiveFault;

/// Blocks held at most. A daemon that never saves its blocks cannot grow memory past this;
/// the oldest finished block goes first.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) const MAX_LIVE_BLOCKS: usize = 64;

/// Deltas held at most behind a missing `delta_seq`. Past this the reader reports
/// `LiveFault::Gap` and re-hydrates, so a lost delta cannot grow memory (ADR 0011).
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) const MAX_HELD_DELTAS: usize = 1_024;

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
    pub text: String,
    /// `text_block_stop` or `thinking_block_stop` arrived; the saved row is next.
    pub finished: bool,
    // TODO: `message_seq` and `block_seq` for the web's order (message_seq, block_seq, id), and
    // `next_delta_seq` plus a held map for deltas that arrive ahead of a gap: release in
    // delta_seq order, stall on a gap (useSmoothAccumulatedTextContent), and past
    // MAX_HELD_DELTAS report LiveFault::Gap and re-hydrate.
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
    content: String,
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
}

impl LiveTextState {
    /// The saved row for `event` arrived on the events shape: its live block leaves, with
    /// its key index entries (in-progress-text-blocks rule).
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn handoff(&mut self, event: &str) -> bool {
        let _ = event;
        todo!()
    }

    /// Drops blocks a newer saved row has passed, which will never be saved themselves
    /// (stream-handoff-suppression rule, `streamingHandoffSuppression.ts`).
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn suppress_passed(&mut self, newest_saved_created_at_ms: i64) -> bool {
        let _ = newest_saved_created_at_ms;
        todo!()
    }

    /// Applies one change; returns whether `text` changed.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn apply(&mut self, change: StreamValue) -> bool {
        let (kind, part) = match change.kind.as_str() {
            "text_block_start" => (LiveBlockKind::Text, Part::Start),
            "text_delta" => (LiveBlockKind::Text, Part::Delta),
            "text_block_stop" => (LiveBlockKind::Text, Part::Stop),
            "thinking_block_start" => (LiveBlockKind::Thinking, Part::Start),
            "thinking_delta" => (LiveBlockKind::Thinking, Part::Delta),
            "thinking_block_stop" => (LiveBlockKind::Thinking, Part::Stop),
            // Saved rows come from the events shape; message markers carry no text.
            _ => return false,
        };
        if change.headers.operation == "delete" {
            // The daemon deletes every row of a block it discards, so the first one removes it.
            let Some(id) = self.block_of_key.remove(&change.key) else {
                return false;
            };
            let before = self.text.blocks.len();
            self.text
                .blocks
                .retain(|block| block.conversation_event_id != id);
            return self.text.blocks.len() != before;
        }
        if self.block_of_key.contains_key(&change.key) {
            return false;
        }
        let Some(value) = change
            .value
            .and_then(|value| serde_json::from_value::<BlockValue>(value).ok())
        else {
            return false;
        };
        self.block_of_key
            .insert(change.key, value.conversation_event_id.clone());
        let index = if let Some(index) = self
            .text
            .blocks
            .iter()
            .position(|block| block.conversation_event_id == value.conversation_event_id)
        {
            index
        } else {
            self.text.blocks.push(LiveBlock {
                conversation_event_id: value.conversation_event_id,
                kind,
                text: String::new(),
                finished: false,
            });
            self.text.blocks.len() - 1
        };
        let block = &mut self.text.blocks[index];
        match part {
            Part::Start => {}
            Part::Delta => block.text.push_str(&value.content),
            Part::Stop => block.finished = true,
        }
        true
    }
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

    /// A wire value as `stream-producer.service.ts` appends it.
    fn insert(kind: &str, key: &str, block: &str, content: Option<&str>) -> Value {
        let mut value = json!({"id": key, "session_id": "s1", "message_seq": 0, "timestamp": 1,
            "type": kind, "block_seq": 0, "conversation_event_id": block});
        if let Some(content) = content {
            value["content"] = json!(content);
            value["delta_seq"] = json!(0);
        }
        json!({"type": kind, "key": key, "value": value,
            "headers": {"operation": "insert", "timestamp": "2026-12-13T20:25:20.512Z"}})
    }

    fn delete(kind: &str, key: &str) -> Value {
        json!({"type": kind, "key": key,
            "headers": {"operation": "delete", "timestamp": "2026-12-13T20:25:21.000Z"}})
    }

    fn apply_all(values: Vec<Value>) -> LiveText {
        let mut state = LiveTextState::default();
        for value in values {
            state.apply(serde_json::from_value(value).unwrap());
        }
        state.text
    }

    #[test]
    fn text_and_thinking_blocks_build_up_from_deltas_in_stream_order() {
        // Given a thinking block that finishes, then a text block still typing, with message markers
        let text = apply_all(vec![
            json!({"type": "message_start", "key": "m1", "value": {"id": "m1", "session_id": "s1",
                "message_seq": 0, "timestamp": 1, "type": "message_start"}, "headers": {"operation": "insert"}}),
            insert("thinking_block_start", "k1", OTHER, None),
            insert("thinking_delta", "k2", OTHER, Some("Let me ")),
            insert("thinking_delta", "k3", OTHER, Some("look.")),
            insert("thinking_block_stop", "k4", OTHER, None),
            insert("text_block_start", "k5", BLOCK, None),
            insert("text_delta", "k6", BLOCK, Some("Hel")),
            insert("text_delta", "k7", BLOCK, Some("lo")),
        ]);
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
            insert("text_delta", "k1", OTHER, Some("once")),
            insert("text_delta", "k1", OTHER, Some("once")),
        ]);
        // Then only the live block exists and the delta counts once
        assert_eq!(text.blocks.len(), 1);
        assert_eq!(text.blocks[0].text, "once");
    }

    #[test]
    fn deleting_a_discarded_blocks_rows_removes_the_block() {
        // Given two blocks, then the daemon discards the first: deletes for its start and delta keys
        let text = apply_all(vec![
            insert("text_block_start", "k1", BLOCK, None),
            insert("text_delta", "k2", BLOCK, Some("draft")),
            insert("text_block_start", "k3", OTHER, None),
            delete("text_block_start", "k1"),
            delete("text_delta", "k2"),
        ]);
        // Then only the second block is left
        assert_eq!(text.blocks.len(), 1);
        assert_eq!(text.blocks[0].conversation_event_id, OTHER);
    }
}
