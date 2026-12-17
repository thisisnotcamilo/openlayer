//! The transcript fold against goldens the web's own `useSessionEvents` and artifact
//! classification produced (ADR-44, criterion 4). Regenerate them with
//! `apps/openlayer-tui/scripts/check-transcript-parity.sh --write`.
//!
//! Real sessions captured with `--capture` are checked too when
//! `OPENLAYER_TUI_TRANSCRIPT_CORPUS` names their directory; they stay out of git (ADR-12).

#![allow(clippy::disallowed_macros, reason = "the goldens are JSON fixtures")]

use std::path::{Path, PathBuf};

use openlayer_client::parity::domain::{
    Approval, ApprovalStatus, Artifact, ArtifactBody, ArtifactKind, ConversationEvent, EventType,
    Role,
};
use openlayer_client::parity::transcript::{
    ArtifactChange, FoldInput, ToolCall, ToolOutcome, Transcript, TranscriptItem, artifact_groups,
    current_turn_start, fold,
};
use serde_json::{Value, json};

struct Rows {
    events: Vec<ConversationEvent>,
    approvals: Vec<Approval>,
    artifacts: Vec<Artifact>,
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
    let artifacts = rows(fixture, "artifacts")
        .iter()
        .map(|row| Artifact {
            id: text(row, "id").expect("artifact id").into(),
            task_id: None,
            file_name: text(row, "file_name").expect("file_name"),
            kind: ArtifactKind::Other,
            body: ArtifactBody::Remote,
            content_hash: String::new(),
            last_updated_at_ms: int(row, "last_updated_at"),
            is_deleted: row["is_deleted"].as_bool().expect("is_deleted"),
            resource_owner_user_id: String::new(),
        })
        .collect();
    Rows {
        events,
        approvals,
        artifacts,
    }
}

/// The golden's form of a fold: what each row is, never how the shell draws it.
fn to_golden(transcript: &Transcript, artifacts: &[Artifact]) -> Value {
    fn tool(call: &ToolCall) -> Value {
        let outcome = match &call.outcome {
            ToolOutcome::Running => json!({ "state": "running" }),
            ToolOutcome::Done { result } => json!({ "state": "done", "result": result }),
            ToolOutcome::NeedsApproval { approval, status } => json!({
                "state": "approval",
                "approval": approval,
                "status": format!("{status:?}").to_lowercase(),
            }),
        };
        let artifact = call.artifact.as_ref().map(|a| {
            let change = match a.change {
                ArtifactChange::Created => "created",
                ArtifactChange::Edited => "edited",
                ArtifactChange::Read => "read",
            };
            json!({ "id": a.artifact, "fileName": a.file_name, "change": change })
        });
        json!({
            "kind": "tool",
            "id": call.id,
            "toolCallId": call.tool_call_id,
            "name": call.name,
            "input": call.input,
            "outcome": outcome,
            "artifact": artifact,
            "children": call.children.iter().map(tool).collect::<Vec<_>>(),
        })
    }
    let current = current_turn_start(&transcript.items);
    let items: Vec<Value> = transcript
        .items
        .iter()
        .enumerate()
        .map(|(index, item)| match item {
            TranscriptItem::User { id, text, .. } => {
                json!({ "kind": "user", "id": id, "text": text })
            }
            TranscriptItem::Assistant { id, text, .. } => {
                json!({ "kind": "assistant", "id": id, "text": text })
            }
            TranscriptItem::Thinking { id, text, .. } => {
                json!({ "kind": "thinking", "id": id, "text": text })
            }
            TranscriptItem::System { id, text } => {
                json!({ "kind": "system", "id": id, "text": text })
            }
            TranscriptItem::Tool(call) => {
                let mut golden = tool(call);
                golden["currentTurn"] = json!(current.is_some_and(|start| index >= start));
                golden
            }
        })
        .collect();
    let groups = artifact_groups(transcript, artifacts);
    json!({
        "items": items,
        "artifactGroups": {
            "created": groups.created,
            "edited": groups.edited,
            "source": groups.source,
            "unreferenced": groups.unreferenced,
        },
    })
}

fn fold_fixture(path: &Path) -> Value {
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(path).expect("fixture"))
        .expect("fixture JSON");
    let rows = decode(&fixture);
    let transcript = fold(
        FoldInput {
            session: None,
            events: &rows.events,
            queued: &[],
            approvals: &rows.approvals,
            artifacts: &rows.artifacts,
            live: None,
        },
        1,
    );
    to_golden(&transcript, &rows.artifacts)
}

/// Names of the fixtures whose fold differs from their golden, with the first difference.
fn mismatches(fixtures: &Path, goldens: &Path) -> (usize, Vec<String>) {
    let mut files: Vec<PathBuf> = std::fs::read_dir(fixtures)
        .expect("fixtures dir")
        .map(|entry| entry.expect("dir entry").path())
        .filter(|path| path.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    let mut failures = Vec::new();
    for file in &files {
        let name = file.file_name().expect("file name");
        let golden: Value = serde_json::from_str(
            &std::fs::read_to_string(goldens.join(name)).expect("golden for every fixture"),
        )
        .expect("golden JSON");
        let actual = fold_fixture(file);
        if actual != golden {
            failures.push(format!(
                "{}: {}",
                name.display(),
                first_difference(&golden, &actual, "")
            ));
        }
    }
    (files.len(), failures)
}

fn first_difference(expected: &Value, actual: &Value, at: &str) -> String {
    match (expected, actual) {
        (Value::Object(e), Value::Object(a)) => {
            for (key, value) in e {
                let other = a.get(key).unwrap_or(&Value::Null);
                if value != other {
                    return first_difference(value, other, &format!("{at}.{key}"));
                }
            }
            format!("{at}: extra keys in {actual}")
        }
        (Value::Array(e), Value::Array(a)) => {
            for (index, (value, other)) in e.iter().zip(a).enumerate() {
                if value != other {
                    return first_difference(value, other, &format!("{at}[{index}]"));
                }
            }
            format!("{at}: web has {} entries, fold has {}", e.len(), a.len())
        }
        _ => format!("{at}: web {expected}, fold {actual}"),
    }
}

#[test]
fn fold_matches_the_web_on_every_synthetic_fixture() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/transcript-parity");
    let (count, failures) = mismatches(&root.join("fixtures"), &root.join("goldens"));
    assert!(count > 0, "no fixtures found");
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn fold_matches_the_web_on_captured_sessions() {
    let Some(corpus) = std::env::var_os("OPENLAYER_TUI_TRANSCRIPT_CORPUS") else {
        eprintln!("skipped: set OPENLAYER_TUI_TRANSCRIPT_CORPUS to check captured sessions");
        return;
    };
    let corpus = PathBuf::from(corpus);
    let (count, failures) = mismatches(&corpus.join("fixtures"), &corpus.join("goldens"));
    eprintln!(
        "captured sessions: {} of {count} match the web",
        count - failures.len()
    );
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
