//! The differential test of ADR 0011: every transcript parity fixture and every captured
//! corpus session folds to the same items whole, by turns, and fed through `EventLog` and
//! `TranscriptCache` as shuffled delta splits. Plus the cache's pointer stability.

#![allow(
    clippy::disallowed_macros,
    reason = "fixtures are JSON rows, decoded the way tests/transcript_parity.rs does"
)]

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::*;

struct Rows {
    events: Vec<ConversationEvent>,
    approvals: Vec<Approval>,
}

fn text(row: &Value, column: &str) -> Option<String> {
    row.get(column).and_then(Value::as_str).map(str::to_owned)
}

fn int(row: &Value, column: &str) -> i64 {
    match &row[column] {
        Value::String(s) => s.parse().expect("int8 column"),
        v => v.as_i64().expect("int8 column"),
    }
}

fn rows(fixture: &Value, key: &str) -> Vec<Value> {
    fixture
        .get(key)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn decode(fixture: &Value) -> Rows {
    let events = rows(fixture, "events")
        .iter()
        .map(|row| ConversationEvent {
            id: text(row, "id").expect("event id"),
            session_id: text(row, "session_id").unwrap_or_default().into(),
            event_type: match row["event_type"].as_str() {
                Some("message") => EventType::Message,
                Some("tool_call") => EventType::ToolCall,
                Some("tool_result") => EventType::ToolResult,
                Some("thinking") => EventType::Thinking,
                Some("system") => EventType::System,
                other => panic!("unknown event_type {other:?}"),
            },
            role: match row["role"].as_str() {
                Some("user") => Role::User,
                Some("assistant") => Role::Assistant,
                Some("system") => Role::System,
                other => panic!("unknown role {other:?}"),
            },
            content: text(row, "content"),
            tool_call_id: text(row, "tool_call_id"),
            tool_name: text(row, "tool_name"),
            tool_input_json: row.get("tool_input_json").filter(|v| !v.is_null()).cloned(),
            parent_tool_use_id: text(row, "parent_tool_use_id"),
            tool_result_for_id: text(row, "tool_result_for_id"),
            tool_result_content: text(row, "tool_result_content"),
            approval_id: text(row, "approval_id").map(Into::into),
            user_name: text(row, "user_name"),
            created_at_ms: int(row, "created_at"),
        })
        .collect();
    let approvals = rows(fixture, "approvals")
        .iter()
        .map(|row| Approval {
            id: text(row, "id").expect("approval id").into(),
            session_id: text(row, "session_id").unwrap_or_default().into(),
            tool_use_id: text(row, "tool_use_id"),
            tool_name: None,
            tool_input: None,
            status: match row["status"].as_str() {
                Some("pending") => ApprovalStatus::Pending,
                Some("approved") => ApprovalStatus::Approved,
                Some("denied") => ApprovalStatus::Denied,
                other => panic!("unknown approval status {other:?}"),
            },
            created_at_ms: int(row, "created_at"),
        })
        .collect();
    Rows { events, approvals }
}

fn fixtures(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .expect("fixtures dir")
        .map(|entry| entry.expect("dir entry").path())
        .filter(|path| path.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    files
}

fn load(path: &Path) -> Rows {
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(path).expect("fixture"))
        .expect("fixture JSON");
    decode(&fixture)
}

/// xorshift64, so a failing split replays from its seed without a rand dependency.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % n.max(1) as u64).expect("below n")
    }

    fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            items.swap(i, self.below(i + 1));
        }
    }
}

fn whole(events: &[ConversationEvent], approvals: &[Approval]) -> Vec<TranscriptItem> {
    transcript::fold(
        FoldInput {
            session: None,
            events,
            queued: &[],
            approvals,
            artifacts: &[],
            live: None,
        },
        0,
    )
    .items
}

fn concatenated(cache: &TranscriptCache) -> Vec<TranscriptItem> {
    cache
        .turns()
        .iter()
        .flat_map(|turn| turn.items.iter().cloned())
        .collect()
}

fn rebuild(cache: &mut TranscriptCache, log: &EventLog, approvals: &[Approval]) {
    cache.update(TranscriptChange::Rebuild, log, approvals, &[]);
}

/// Feeds `rows` as one `Partial` of a random subset, then `UpToDate` batches of the rest in
/// random order, a few removals, and their re-inserts.
fn fed_as_deltas(rows: &Rows, seed: u64) -> (EventLog, TranscriptCache) {
    let mut rng = Rng(seed);
    let mut shuffled = rows.events.clone();
    rng.shuffle(&mut shuffled);
    let mut rest = shuffled.split_off(rng.below(shuffled.len() + 1));
    let mut log = EventLog::default();
    let mut cache = TranscriptCache::default();
    log.extend_and_sort(shuffled);
    rebuild(&mut cache, &log, &rows.approvals);

    let approvals = &rows.approvals;
    let batch = |log: &mut EventLog, cache: &mut TranscriptCache, batch: Vec<ConversationEvent>| {
        let ids: Vec<EventId> = batch.iter().map(|row| row.id.clone()).collect();
        for row in batch {
            log.upsert(row);
        }
        let positions: Vec<usize> = ids.iter().filter_map(|id| log.position(id)).collect();
        cache.update(
            TranscriptChange::Events {
                positions: &positions,
            },
            log,
            approvals,
            &[],
        );
    };
    while !rest.is_empty() {
        let size = 1 + rng.below(rest.len().min(rows.events.len() / 20 + 1));
        let tail = rest.split_off(rest.len() - size);
        batch(&mut log, &mut cache, tail);
    }

    let removed: Vec<ConversationEvent> = (0..3.min(rows.events.len()))
        .map(|_| log.rows()[rng.below(log.rows().len())].clone())
        .collect();
    for row in &removed {
        if let Some(position) = log.remove(&row.id) {
            cache.update(
                TranscriptChange::Events {
                    positions: &[position],
                },
                &log,
                approvals,
                &[],
            );
            assert_eq!(
                concatenated(&cache),
                whole(log.rows(), approvals),
                "after removing {}",
                row.id
            );
        }
    }
    batch(&mut log, &mut cache, removed);
    (log, cache)
}

/// Asserts the three folds agree. Returns how many candidate boundaries a crossing reference
/// merged away, for the report on the ADR's open question.
fn assert_differential(name: &str, rows: &Rows) -> (usize, usize) {
    let expected = whole(&rows.events, &rows.approvals);

    let mut log = EventLog::default();
    log.extend_and_sort(rows.events.clone());
    let mut cache = TranscriptCache::default();
    rebuild(&mut cache, &log, &rows.approvals);
    assert_eq!(concatenated(&cache), expected, "{name}: by turns");
    for turn in cache.turns() {
        assert_eq!(
            turn.items.len(),
            turn.keys.len(),
            "{name}: one key per item"
        );
    }
    let keys: Vec<&ItemKey> = cache.turns().iter().flat_map(|t| &t.keys).collect();
    assert!(
        keys.windows(2).all(|pair| pair[0] < pair[1]),
        "{name}: keys follow display order"
    );

    for seed in [0x9E37_79B9_7F4A_7C15, 0xD1B5_4A32_D192_ED03] {
        let (fed, fed_cache) = fed_as_deltas(rows, seed);
        assert_eq!(
            fed.rows().len(),
            log.rows().len(),
            "{name}: rows after deltas"
        );
        assert_eq!(
            concatenated(&fed_cache),
            expected,
            "{name}: shuffled deltas, seed {seed:#x}"
        );
    }

    let candidates = log
        .rows()
        .iter()
        .skip(1)
        .filter(|row| is_real_root_user_message(row))
        .count();
    (candidates, candidates - (cache.turns().len() - 1))
}

#[test]
fn every_parity_fixture_folds_the_same_whole_by_turns_and_as_shuffled_deltas() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/transcript-parity/fixtures");
    let files = fixtures(&dir);
    assert!(!files.is_empty(), "no fixtures found");
    for file in files {
        assert_differential(&file.display().to_string(), &load(&file));
    }
}

#[test]
fn every_captured_session_folds_the_same_whole_by_turns_and_as_shuffled_deltas() {
    let Some(corpus) = std::env::var_os("OPENLAYER_TUI_TRANSCRIPT_CORPUS") else {
        eprintln!(
            "SKIPPED: the differential fold over captured sessions did not run. Set \
             OPENLAYER_TUI_TRANSCRIPT_CORPUS to a directory holding fixtures/ to run it."
        );
        return;
    };
    let files = fixtures(&PathBuf::from(corpus).join("fixtures"));
    assert!(!files.is_empty(), "the corpus holds no fixtures");
    let (mut candidates, mut merged) = (0, 0);
    for file in &files {
        let rows = load(file);
        let (session_candidates, session_merged) =
            assert_differential(&file.display().to_string(), &rows);
        if session_merged > 0 {
            eprintln!(
                "merged spans: {}: {session_merged} of {session_candidates} turn boundaries, {} events",
                file.file_name()
                    .map_or_else(String::new, |n| n.to_string_lossy().into_owned()),
                rows.events.len()
            );
        }
        candidates += session_candidates;
        merged += session_merged;
    }
    eprintln!(
        "captured sessions: {} folded equal; {merged} of {candidates} turn boundaries merged",
        files.len()
    );
}

fn event(id: &str, at: i64, event_type: EventType, role: Role) -> ConversationEvent {
    ConversationEvent {
        id: id.into(),
        session_id: "s1".into(),
        event_type,
        role,
        content: Some(id.into()),
        tool_call_id: None,
        tool_name: None,
        tool_input_json: None,
        parent_tool_use_id: None,
        tool_result_for_id: None,
        tool_result_content: None,
        approval_id: None,
        user_name: None,
        created_at_ms: at,
    }
}

fn user(id: &str, at: i64) -> ConversationEvent {
    event(id, at, EventType::Message, Role::User)
}

fn reply(id: &str, at: i64) -> ConversationEvent {
    event(id, at, EventType::Message, Role::Assistant)
}

fn call(id: &str, at: i64, tool_call_id: &str) -> ConversationEvent {
    ConversationEvent {
        tool_call_id: Some(tool_call_id.into()),
        tool_name: Some("Bash".into()),
        ..event(id, at, EventType::ToolCall, Role::Assistant)
    }
}

fn result(id: &str, at: i64, for_id: &str) -> ConversationEvent {
    ConversationEvent {
        tool_result_for_id: Some(for_id.into()),
        tool_result_content: Some("ok".into()),
        ..event(id, at, EventType::ToolResult, Role::User)
    }
}

fn compaction(id: &str, at: i64) -> ConversationEvent {
    ConversationEvent {
        content: Some(r#"{"kind":"context_compaction"}"#.into()),
        ..event(id, at, EventType::System, Role::System)
    }
}

/// Upserts one row the way the store does and applies its change.
fn upsert(log: &mut EventLog, cache: &mut TranscriptCache, row: ConversationEvent) {
    let position = log.upsert(row);
    cache.update(
        TranscriptChange::Events {
            positions: &[position],
        },
        log,
        &[],
        &[],
    );
}

fn loaded(rows: Vec<ConversationEvent>) -> (EventLog, TranscriptCache) {
    let mut log = EventLog::default();
    log.extend_and_sort(rows);
    let mut cache = TranscriptCache::default();
    rebuild(&mut cache, &log, &[]);
    (log, cache)
}

fn turn_ids(cache: &TranscriptCache) -> Vec<Vec<&str>> {
    cache
        .turns()
        .iter()
        .map(|turn| turn.keys.iter().map(|key| key.id.as_str()).collect())
        .collect()
}

#[test]
fn snapshot_rows_arriving_unsorted_are_held_in_created_at_then_id_order() {
    // Given snapshot rows out of order, two of them at the same millisecond
    let mut log = EventLog::default();
    log.extend_and_sort(vec![reply("b", 2), user("z", 1), reply("a", 2)]);
    // When a backdated row and a replacement that moves a row later arrive
    assert_eq!(log.upsert(user("first", 0)), 0);
    assert_eq!(log.upsert(user("z", 3)), 3);
    // Then rows read in (created_at, id) order and a removal names the position it held
    let ids: Vec<&str> = log.rows().iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, ["first", "a", "b", "z"]);
    assert_eq!(log.remove("a"), Some(1));
    assert_eq!(log.remove("a"), None);
    assert!(!log.contains("a"));
}

#[test]
fn a_tail_change_keeps_every_earlier_turn_pointer() {
    // Given two turns
    let (mut log, mut cache) = loaded(vec![user("u1", 1), reply("a1", 2), user("u2", 3)]);
    let before: Vec<Arc<Turn>> = cache.turns().to_vec();
    // When the agent replies in the last turn
    upsert(&mut log, &mut cache, reply("a2", 4));
    // Then the first turn is the same allocation and only the last one changed
    assert!(Arc::ptr_eq(&before[0], &cache.turns()[0]));
    assert!(!Arc::ptr_eq(&before[1], &cache.turns()[1]));
    assert_eq!(turn_ids(&cache), [vec!["u1", "a1"], vec!["u2", "a2"]]);

    // When a new user message opens a third turn
    let before: Vec<Arc<Turn>> = cache.turns().to_vec();
    upsert(&mut log, &mut cache, user("u3", 5));
    // Then both earlier turns keep their pointers
    assert!(Arc::ptr_eq(&before[0], &cache.turns()[0]));
    assert!(Arc::ptr_eq(&before[1], &cache.turns()[1]));
    assert_eq!(cache.turns().len(), 3);
}

#[test]
fn a_rebuild_with_the_same_rows_keeps_every_turn_pointer() {
    // Given two folded turns
    let (log, mut cache) = loaded(vec![user("u1", 1), user("u2", 3)]);
    let before: Vec<Arc<Turn>> = cache.turns().to_vec();
    // When a Replace delta brings the same rows
    rebuild(&mut cache, &log, &[]);
    // Then no turn is laid out again
    assert!(
        before
            .iter()
            .zip(cache.turns())
            .all(|(a, b)| Arc::ptr_eq(a, b))
    );
}

#[test]
fn a_result_for_an_earlier_turns_call_merges_the_turns() {
    // Given a call in the first turn whose result has not arrived, and a second turn
    let (mut log, mut cache) = loaded(vec![user("u1", 1), call("c1", 2, "t1"), user("u2", 3)]);
    assert_eq!(cache.turns().len(), 2);
    // When the result arrives after the second user message
    upsert(&mut log, &mut cache, result("r1", 4, "t1"));
    // Then one turn holds both, and the call shows done as the whole fold shows it
    assert_eq!(turn_ids(&cache), [vec!["u1", "c1", "u2"]]);
    assert_eq!(concatenated(&cache), whole(log.rows(), &[]));
}

#[test]
fn skill_prompts_local_commands_and_interrupts_do_not_open_a_turn() {
    // Given user messages the agent injected after a real one
    let injected = |id: &str, at: i64, text: &str| ConversationEvent {
        content: Some(text.into()),
        ..user(id, at)
    };
    let (_, cache) = loaded(vec![
        user("u1", 1),
        injected("skill", 2, "Base directory for this skill: /x"),
        injected(
            "cmd",
            3,
            "<local-command-stdout>done</local-command-stdout>",
        ),
        injected("stop", 4, "[Request interrupted by user]"),
        user("u2", 5),
    ]);
    // Then only the typed messages start turns
    assert_eq!(
        turn_ids(&cache),
        [vec!["u1", "cmd", "stop"], vec!["u2"]],
        "the skill prompt is folded away, the others stay in the first turn"
    );
}

#[test]
fn a_backdated_insert_moves_no_key_of_an_unchanged_item() {
    // Given three turns
    let (mut log, mut cache) = loaded(vec![user("u1", 10), user("u2", 20), user("u3", 30)]);
    let before: Vec<Arc<Turn>> = cache.turns().to_vec();
    // When a row lands inside the first turn with an earlier timestamp than the rest
    upsert(&mut log, &mut cache, reply("late", 11));
    // Then the later turns keep their pointers and every earlier key is still present
    assert!(Arc::ptr_eq(&before[1], &cache.turns()[1]));
    assert!(Arc::ptr_eq(&before[2], &cache.turns()[2]));
    assert_eq!(
        cache.turns()[0].keys,
        [
            ItemKey {
                created_at_ms: 10,
                id: "u1".into()
            },
            ItemKey {
                created_at_ms: 11,
                id: "late".into()
            },
        ]
    );
}

#[test]
fn turns_up_to_the_last_compaction_are_compacted() {
    // Given a compaction in the second of three turns
    let (mut log, mut cache) = loaded(vec![
        user("u1", 1),
        user("u2", 2),
        compaction("c", 3),
        user("u3", 4),
    ]);
    let flags: Vec<bool> = cache.turns().iter().map(|t| t.compacted).collect();
    assert_eq!(flags, [true, true, false]);
    // When a later compaction arrives in the last turn
    upsert(&mut log, &mut cache, compaction("c2", 5));
    // Then every turn is behind it
    assert!(cache.turns().iter().all(|t| t.compacted));
}

#[test]
fn an_approval_change_refolds_only_the_turn_holding_its_call() {
    // Given two turns, the second with a call waiting for approval
    let (log, mut cache) = loaded(vec![user("u1", 1), user("u2", 2), call("c", 3, "t")]);
    let mut approval = Approval {
        id: "ap".into(),
        session_id: "s1".into(),
        tool_use_id: Some("t".into()),
        tool_name: None,
        tool_input: None,
        status: ApprovalStatus::Pending,
        created_at_ms: 3,
    };
    let ids = ["t".to_owned()];
    let change = || TranscriptChange::Approvals { tool_use_ids: &ids };
    cache.update(change(), &log, std::slice::from_ref(&approval), &[]);
    assert_eq!(cache.pending_approvals().len(), 1);
    let before: Vec<Arc<Turn>> = cache.turns().to_vec();
    // When it is approved
    approval.status = ApprovalStatus::Approved;
    cache.update(change(), &log, std::slice::from_ref(&approval), &[]);
    // Then the first turn keeps its pointer, the second refolds, and nothing waits
    assert!(Arc::ptr_eq(&before[0], &cache.turns()[0]));
    assert_ne!(before[1], cache.turns()[1]);
    assert!(cache.pending_approvals().is_empty());
}

#[test]
fn a_queued_row_hides_once_its_event_is_saved() {
    // Given a pending queued message
    let queued = [QueuedMessage {
        id: "m".into(),
        session_id: "s1".into(),
        content: "hi".into(),
        status: QueuedMessageStatus::Pending,
        author_display_name: None,
        created_at_ms: 1,
    }];
    let mut log = EventLog::default();
    let mut cache = TranscriptCache::default();
    cache.update(TranscriptChange::Queued, &log, &[], &queued);
    assert_eq!(cache.queued().len(), 1);
    // When the daemon saves it as an event with the same id
    let position = log.upsert(user("m", 2));
    cache.update(
        TranscriptChange::Events {
            positions: &[position],
        },
        &log,
        &[],
        &queued,
    );
    // Then it leaves the queued list and shows in the transcript
    assert!(cache.queued().is_empty());
    assert_eq!(turn_ids(&cache), [vec!["m"]]);
}

#[test]
fn an_update_in_place_refolds_its_turn() {
    // Given two turns
    let (mut log, mut cache) = loaded(vec![user("u1", 1), reply("a1", 2), user("u2", 3)]);
    let before: Vec<Arc<Turn>> = cache.turns().to_vec();
    // When the first turn's reply is updated with the same created_at
    upsert(
        &mut log,
        &mut cache,
        ConversationEvent {
            content: Some("edited".into()),
            ..reply("a1", 2)
        },
    );
    // Then the first turn shows the new text and the second keeps its pointer
    assert_eq!(
        cache.turns()[0].items[1],
        TranscriptItem::Assistant {
            id: "a1".into(),
            text: "edited".into(),
            live: false,
        }
    );
    assert!(Arc::ptr_eq(&before[1], &cache.turns()[1]));
}
