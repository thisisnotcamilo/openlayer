//! Shape values to typed rows.
//!
//! Electric sends every column as Postgres text (or null). The `electric-schema` header names
//! each column's type, and values are parsed the way `@electric-sql/client` 1.5.28's
//! `defaultParser` does, with openlayer's `ELECTRIC_ROW_PARSER` override for jsonb
//! (`packages/sync/src/electric-collection.ts`).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::commands::{Reported, ReportedCommands};
use crate::domain::{
    Approval, ApprovalStatus, Artifact, ArtifactBody, ArtifactKind, AutoAdvanceFlags, Comment,
    CommentKind, ConversationEvent, EventType, Host, MultiplayerPrompting, PermissionsMode,
    QueuedMessage, QueuedMessageId, QueuedMessageStatus, Role, Session, SessionErrorReason,
    SessionHost, SessionLabel, SessionStatus, Task, TaskUserSettings,
};
use crate::domain::{ApprovalId, ArtifactId, CommentId, IdError, SessionId, TaskId};
use crate::error::DecodeError;

type Result<T, E = DecodeError> = std::result::Result<T, E>;

/// Column name to Postgres type name, from the `electric-schema` header.
pub(crate) type Schema = HashMap<String, String>;

pub(crate) fn parse_schema(header: &str) -> Result<Schema> {
    let columns: Map<String, Value> =
        serde_json::from_str(header).map_err(|error| DecodeError {
            what: "electric-schema header",
            detail: error.to_string(),
        })?;
    Ok(columns
        .into_iter()
        .filter_map(|(name, info)| Some((name, info.get("type")?.as_str()?.to_owned())))
        .collect())
}

// shortcut: array types (`dims`) stay as their text form; no synced column here is an array, upgrade
// with a port of `pgArrayParser` when one is.
fn parse_value(column_type: Option<&str>, raw: &Value) -> Value {
    let Value::String(text) = raw else {
        return raw.clone();
    };
    match column_type {
        // JS parses int8 to BigInt; i64 holds every int8.
        Some("int2" | "int4" | "int8") => text
            .parse::<i64>()
            .map_or_else(|_| raw.clone(), Value::from),
        Some("float4" | "float8") => text
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map_or_else(|| raw.clone(), Value::Number),
        Some("bool") => Value::Bool(text == "true" || text == "t"),
        Some("json") => serde_json::from_str(text).unwrap_or_else(|_| raw.clone()),
        Some("jsonb") => {
            serde_json::from_str(text).map_or_else(|_| raw.clone(), decode_legacy_jsonb_string)
        }
        _ => raw.clone(),
    }
}

/// `decodeLegacyJsonbString`: older writers stored JSON text inside a jsonb string, so a string
/// that parses to an object or array is that object; any other string stays a string.
fn decode_legacy_jsonb_string(value: Value) -> Value {
    let Value::String(text) = &value else {
        return value;
    };
    match serde_json::from_str::<Value>(text) {
        Ok(parsed @ (Value::Object(_) | Value::Array(_))) => parsed,
        _ => value,
    }
}

pub(crate) fn typed_row(schema: &Schema, raw: &Map<String, Value>) -> Map<String, Value> {
    raw.iter()
        .map(|(name, value)| {
            (
                name.clone(),
                parse_value(schema.get(name).map(String::as_str), value),
            )
        })
        .collect()
}

pub(crate) trait ShapeRow: Clone + Send + Sync + 'static {
    const WHAT: &'static str;
    fn decode(row: &Map<String, Value>) -> Result<Self>;
}

fn text(row: &Map<String, Value>, what: &'static str, column: &str) -> Result<String> {
    optional_text(row, column).ok_or_else(|| DecodeError {
        what,
        detail: format!("missing text column {column}"),
    })
}

fn optional_text(row: &Map<String, Value>, column: &str) -> Option<String> {
    row.get(column)?.as_str().map(str::to_owned)
}

/// A UUID id column, parsed at the boundary so a malformed id rejects this row only.
fn id<I>(
    row: &Map<String, Value>,
    what: &'static str,
    column: &str,
    parse: fn(&str) -> std::result::Result<I, IdError>,
) -> Result<I> {
    parse(&text(row, what, column)?).map_err(|error| DecodeError {
        what,
        detail: error.to_string(),
    })
}

fn optional_id<I>(
    row: &Map<String, Value>,
    what: &'static str,
    column: &str,
    parse: fn(&str) -> std::result::Result<I, IdError>,
) -> Result<Option<I>> {
    optional_text(row, column)
        .map(|value| {
            parse(&value).map_err(|error| DecodeError {
                what,
                detail: error.to_string(),
            })
        })
        .transpose()
}

fn int8(row: &Map<String, Value>, what: &'static str, column: &str) -> Result<i64> {
    row.get(column)
        .and_then(Value::as_i64)
        .ok_or_else(|| DecodeError {
            what,
            detail: format!("missing int8 column {column}"),
        })
}

fn bool_column(row: &Map<String, Value>, what: &'static str, column: &str) -> Result<bool> {
    row.get(column)
        .and_then(Value::as_bool)
        .ok_or_else(|| DecodeError {
            what,
            detail: format!("missing bool column {column}"),
        })
}

/// The web's extension checks (`packages/ui/src/lib/file-types.ts`).
fn artifact_kind(file_name: &str) -> ArtifactKind {
    let extension = file_name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "md" | "mdx" => ArtifactKind::Markdown,
        "html" | "htm" => ArtifactKind::Html,
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "ico" | "bmp" | "tiff" => {
            ArtifactKind::Image
        }
        _ => ArtifactKind::Other,
    }
}

impl ShapeRow for Artifact {
    const WHAT: &'static str = "artifact row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        let file_name = text(row, what, "file_name")?;
        // S3-stored rows keep an empty `content`; their bytes come from a presigned URL.
        let body = if optional_text(row, "storage_type").as_deref() == Some("s3") {
            ArtifactBody::Remote
        } else {
            ArtifactBody::Inline(text(row, what, "content")?)
        };
        Ok(Self {
            id: id(row, what, "id", ArtifactId::parse)?,
            task_id: optional_id(row, what, "task_id", TaskId::parse)?,
            kind: artifact_kind(&file_name),
            file_name,
            body,
            content_hash: text(row, what, "content_hash")?,
            last_updated_at_ms: int8(row, what, "last_updated_at")?,
            is_deleted: bool_column(row, what, "is_deleted")?,
            resource_owner_user_id: text(row, what, "resource_owner_user_id")?,
        })
    }
}

impl ShapeRow for Comment {
    const WHAT: &'static str = "artifact comment row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        // Unknown kinds read as plain comments, the column's default, so a newer server cannot hide a thread.
        let kind = row
            .get("kind")
            .and_then(|kind| serde_json::from_value(kind.clone()).ok())
            .unwrap_or(CommentKind::Comment);
        // An anchor that does not parse is shown like a legacy thread, never rewritten.
        let anchor = row
            .get("anchor_json")
            .filter(|anchor| !anchor.is_null())
            .and_then(crate::document::parse_anchor_v2);
        let id = id(row, what, "id", CommentId::parse)?;
        // Mirrors the web's commentAuthorKey, which the feedback export keys display names by.
        let author_key = optional_text(row, "created_by_user_id")
            .or_else(|| optional_text(row, "anonymous_author_id"))
            .unwrap_or_else(|| id.as_str().to_owned());
        Ok(Self {
            id,
            artifact_id: self::id(row, what, "artifact_id", ArtifactId::parse)?,
            parent_id: optional_id(row, what, "reply_to_comment_id", CommentId::parse)?,
            kind,
            content_text: text(row, what, "content_text")?,
            author_key,
            author_display_name: optional_text(row, "anonymous_guest_name").or_else(|| {
                (row.get("created_by_agent") == Some(&Value::Bool(true)))
                    .then(|| "Agent".to_owned())
            }),
            anchor,
            resolved: bool_column(row, what, "is_resolved")?,
            is_deleted: bool_column(row, what, "is_deleted")?,
            created_at_ms: int8(row, what, "created_at")?,
        })
    }
}

fn optional_int8(row: &Map<String, Value>, column: &str) -> Option<i64> {
    row.get(column)?.as_i64()
}

fn optional_json(row: &Map<String, Value>, column: &str) -> Option<Value> {
    row.get(column).filter(|value| !value.is_null()).cloned()
}

impl ShapeRow for Session {
    const WHAT: &'static str = "session row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        // Unknown statuses read as running, so a newer server's state shows as busy and gates intents instead of dropping the session.
        let status = match text(row, what, "status")?.as_str() {
            "ready_for_launch" => SessionStatus::ReadyForLaunch,
            "waiting_for_workspace" => SessionStatus::WaitingForWorkspace,
            "draft" => SessionStatus::Draft,
            "launching" => SessionStatus::Launching,
            "failed" => SessionStatus::Failed,
            "ready_for_input" => SessionStatus::ReadyForInput,
            "needs_approval" => SessionStatus::NeedsApproval,
            "waiting_for_usage_limit" => SessionStatus::WaitingForUsageLimit,
            "interrupt_requested" => SessionStatus::InterruptRequested,
            "interrupted" => SessionStatus::Interrupted,
            "resuming" => SessionStatus::Resuming,
            "lost" => SessionStatus::Lost,
            _ => SessionStatus::Running,
        };
        // An unknown value reads as default instead of dropping the session.
        let permissions_mode = match optional_text(row, "permissions_mode").as_deref() {
            Some("accept_edits") => PermissionsMode::AcceptEdits,
            Some("auto") => PermissionsMode::Auto,
            Some("bypass") => PermissionsMode::Bypass,
            _ => PermissionsMode::Default,
        };
        Ok(Self {
            id: id(row, what, "id", SessionId::parse)?,
            task_id: optional_id(row, what, "task_id", TaskId::parse)?,
            coding_agent: text(row, what, "coding_agent")?,
            host_id: optional_text(row, "host_id"),
            title: optional_text(row, "title"),
            summary: optional_text(row, "summary"),
            prompt: optional_text(row, "prompt"),
            status,
            permissions_mode,
            error_message: optional_text(row, "error_message"),
            error_reason: optional_text(row, "error_reason")
                .and_then(|reason| SessionErrorReason::parse(&reason)),
            created_at_ms: int8(row, what, "created_at")?,
            last_activity_at_ms: optional_int8(row, "last_activity_at"),
            working_directory: optional_text(row, "working_directory"),
            labels: optional_json(row, "labels")
                .map(SessionLabel::decode_list)
                .unwrap_or_default(),
            archived: bool_column(row, what, "archived")?,
            created_by: text(row, what, "created_by")?,
            resource_owner_user_id: text(row, what, "resource_owner_user_id")?,
            model: optional_text(row, "model"),
            resolved_model: optional_text(row, "resolved_model"),
            provider: optional_text(row, "provider"),
            effort: optional_text(row, "effort"),
            fast_mode: row
                .get("fast_mode")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            context_window_tokens: optional_int8(row, "context_window_tokens"),
            context_window_limit: optional_int8(row, "context_window_limit"),
            multiplayer_prompting: MultiplayerPrompting {
                user_ids: optional_json(row, "multiplayer_prompting_user_ids")
                    .and_then(|ids| serde_json::from_value(ids).ok())
                    .unwrap_or_default(),
                started_at_ms: optional_int8(row, "multiplayer_prompting_started_at"),
                expires_at_ms: optional_int8(row, "multiplayer_prompting_expires_at"),
            },
        })
    }
}

fn auto_advance_flags(row: &Map<String, Value>) -> AutoAdvanceFlags {
    let flag = |column: &str| row.get(column).and_then(Value::as_bool).unwrap_or(false);
    AutoAdvanceFlags {
        questions_to_research: flag("auto_advance_questions_to_research"),
        research_to_design: flag("auto_advance_research_to_design"),
        after_plan: flag("auto_advance_plan_to_worktree"),
        worktree_to_implementation: flag("auto_advance_worktree_to_implementation"),
        implementation_to_pr: flag("auto_advance_implementation_to_pr"),
    }
}

impl ShapeRow for TaskUserSettings {
    const WHAT: &'static str = "task user settings row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        Ok(Self {
            id: text(row, what, "id")?,
            task_id: id(row, what, "task_id", TaskId::parse)?,
            user_id: text(row, what, "user_id")?,
            auto_advance: auto_advance_flags(row),
        })
    }
}

impl ShapeRow for Task {
    const WHAT: &'static str = "task row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        Ok(Self {
            id: id(row, what, "id", TaskId::parse)?,
            name: text(row, what, "name")?,
            slug: optional_text(row, "slug"),
            archived: bool_column(row, what, "archived")?,
            is_draft: bool_column(row, what, "is_draft")?,
            resource_owner_user_id: text(row, what, "resource_owner_user_id")?,
            created_at_ms: int8(row, what, "created_at")?,
            updated_at_ms: int8(row, what, "updated_at")?,
            default_working_directory: optional_text(row, "default_working_directory"),
            ticket_id: optional_text(row, "ticket_id"),
            ticket_description: optional_text(row, "ticket_description"),
            ticket_provider: optional_text(row, "ticket_provider"),
            workflow_type: optional_text(row, "workflow_type"),
            worktree_timing: optional_text(row, "worktree_timing"),
            workspace_id: optional_text(row, "workspace_id"),
            auto_advance: auto_advance_flags(row),
        })
    }
}

impl ShapeRow for ConversationEvent {
    const WHAT: &'static str = "conversation event row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        // Unknown event types and roles read as system, so a newer server's event still shows in the transcript.
        let event_type = match text(row, what, "event_type")?.as_str() {
            "message" => EventType::Message,
            "tool_call" => EventType::ToolCall,
            "tool_result" => EventType::ToolResult,
            "thinking" => EventType::Thinking,
            _ => EventType::System,
        };
        let role = match text(row, what, "role")?.as_str() {
            "user" => Role::User,
            "assistant" => Role::Assistant,
            _ => Role::System,
        };
        Ok(Self {
            id: text(row, what, "id")?,
            session_id: id(row, what, "session_id", SessionId::parse)?,
            event_type,
            role,
            content: optional_text(row, "content"),
            tool_call_id: optional_text(row, "tool_call_id"),
            tool_name: optional_text(row, "tool_name"),
            tool_input_json: optional_json(row, "tool_input_json"),
            parent_tool_use_id: optional_text(row, "parent_tool_use_id"),
            tool_result_for_id: optional_text(row, "tool_result_for_id"),
            tool_result_content: optional_text(row, "tool_result_content"),
            approval_id: optional_id(row, what, "approval_id", ApprovalId::parse)?,
            user_name: optional_text(row, "user_name"),
            created_at_ms: int8(row, what, "created_at")?,
        })
    }
}

impl ShapeRow for QueuedMessage {
    const WHAT: &'static str = "queued message row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        // Unknown statuses read as delivered: only `pending` is still waiting, so the queue never shows a message twice.
        let status = match text(row, what, "status")?.as_str() {
            "pending" => QueuedMessageStatus::Pending,
            _ => QueuedMessageStatus::Delivered,
        };
        Ok(Self {
            id: id(row, what, "id", QueuedMessageId::parse)?,
            session_id: id(row, what, "session_id", SessionId::parse)?,
            content: text(row, what, "content")?,
            status,
            author_display_name: optional_text(row, "author_display_name"),
            created_at_ms: int8(row, what, "created_at")?,
        })
    }
}

impl ShapeRow for Approval {
    const WHAT: &'static str = "approval row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        // Unknown statuses read as denied, so the client never offers to answer a prompt the server no longer calls pending.
        let status = match text(row, what, "status")?.as_str() {
            "pending" => ApprovalStatus::Pending,
            "approved" => ApprovalStatus::Approved,
            _ => ApprovalStatus::Denied,
        };
        Ok(Self {
            id: id(row, what, "id", ApprovalId::parse)?,
            session_id: id(row, what, "session_id", SessionId::parse)?,
            tool_use_id: optional_text(row, "tool_use_id"),
            tool_name: optional_text(row, "tool_name"),
            tool_input: optional_json(row, "tool_input"),
            status,
            created_at_ms: int8(row, what, "created_at")?,
        })
    }
}

/// The heartbeat capability of a host that only mirrors sessions started elsewhere.
const ATTACHED_SESSIONS_ONLY: &str = "attachedSessionsOnly";

/// Whether a `capabilities` array in its text form, `{a,b}`, names the mirror capability.
fn mirrors_only(capabilities: Option<&str>) -> bool {
    capabilities.is_some_and(|names| {
        names
            .trim_matches(['{', '}'])
            .split(',')
            .any(|name| name.trim_matches('"') == ATTACHED_SESSIONS_ONLY)
    })
}

impl ShapeRow for Host {
    const WHAT: &'static str = "online host row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        let host_id = text(row, what, "host_id")?;
        let user_id = text(row, what, "user_id")?;
        Ok(Self {
            key: format!("{host_id}/{user_id}"),
            host_id,
            installing_update: optional_text(row, "update_state").as_deref() == Some("installing"),
            desktop: optional_text(row, "distribution").as_deref() == Some("desktop"),
            attached_sessions_only: mirrors_only(optional_text(row, "capabilities").as_deref()),
            host_name: optional_text(row, "host_name"),
            online: text(row, what, "status")? == "online",
            daemon_version: optional_text(row, "daemon_version"),
            last_seen_ms: int8(row, what, "last_seen")?,
            // A catalog this client cannot read leaves the bundled models, not an unusable host.
            supported_models: optional_json(row, "supported_models")
                .and_then(|catalog| serde_json::from_value(catalog).ok()),
        })
    }
}

impl ShapeRow for SessionHost {
    const WHAT: &'static str = "session host row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        let host_id = text(row, what, "host_id")?;
        let user_id = text(row, what, "user_id")?;
        Ok(Self {
            key: format!("{host_id}/{user_id}"),
            host_name: optional_text(row, "host_name"),
            online: text(row, what, "status")? == "online",
            last_seen_ms: int8(row, what, "last_seen")?,
            installing_update: optional_text(row, "update_state").as_deref() == Some("installing"),
            host_id,
            user_id,
        })
    }
}

impl ShapeRow for ReportedCommands {
    const WHAT: &'static str = "agent slash commands row";

    fn decode(row: &Map<String, Value>) -> Result<Self> {
        let what = Self::WHAT;
        let list = |column: &str| -> Result<Vec<Reported>> {
            serde_json::from_value(row.get(column).cloned().unwrap_or(Value::Null)).map_err(
                |error| DecodeError {
                    what,
                    detail: format!("{column}: {error}"),
                },
            )
        };
        let host_id = text(row, what, "host_id")?;
        let agent = text(row, what, "agent")?;
        let workspace_path = text(row, what, "workspace_path")?;
        Ok(Self {
            key: [
                text(row, what, "user_id")?.as_str(),
                &host_id,
                &agent,
                &workspace_path,
            ]
            .join("/"),
            host_id,
            agent,
            workspace_path,
            commands: list("commands")?,
            skills: list("skills")?,
        })
    }
}

#[cfg(test)]
#[expect(
    clippy::disallowed_macros,
    reason = "test fixtures build rows and wire values as JSON"
)]
mod tests {
    use serde_json::json;

    use super::*;

    const TASK: &str = "01a27114-cad0-7903-89d0-000000000001";
    const SESSION: &str = "01a27114-cad0-7903-89d0-000000000002";
    const APPROVAL: &str = "01a27114-cad0-7903-89d0-000000000003";
    const QUEUED: &str = "01a27114-cad0-7903-89d0-000000000004";

    /// The `electric-schema` header the devstack proxy sends for `artifact_comments` (Electric 1.7.12).
    const COMMENTS_SCHEMA: &str = r#"{"anchor_json":{"type":"jsonb"},"anonymous_author_id":{"type":"uuid"},"anonymous_guest_name":{"type":"text"},"artifact_id":{"type":"uuid","not_null":true},"commented_upon_block_text":{"type":"text"},"content_json":{"type":"jsonb"},"content_text":{"type":"text","not_null":true},"created_at":{"type":"int8","not_null":true},"created_at_artifact_version_id":{"type":"uuid"},"created_by_agent":{"type":"bool","not_null":true},"created_by_user_id":{"type":"text"},"created_via_public_share":{"type":"bool","not_null":true},"id":{"type":"uuid","not_null":true,"pk_index":0},"is_deleted":{"type":"bool","not_null":true},"is_resolved":{"type":"bool","not_null":true},"kind":{"type":"text","not_null":true},"next_block_text":{"type":"text"},"previous_block_text":{"type":"text"},"reply_to_comment_id":{"type":"uuid"},"resolved_by_user_id":{"type":"text"},"resource_owner_user_id":{"type":"text","not_null":true},"task_id":{"type":"uuid","not_null":true},"updated_at":{"type":"int8","not_null":true}}"#;

    fn comment_value(content_json: &Value, anchor_json: &Value) -> Map<String, Value> {
        let Value::Object(row) = json!({
            "id": "01a27114-cad0-7903-89d0-0000000000c1", "artifact_id": "01a27114-cad0-7903-89d0-0000000000a1", "reply_to_comment_id": null, "kind": "approval",
            "content_text": "ok", "anonymous_guest_name": null, "is_resolved": "f", "is_deleted": "false",
            "created_at": "1796833496560", "created_by_agent": "true",
            "content_json": content_json, "anchor_json": anchor_json,
        }) else {
            unreachable!()
        };
        row
    }

    #[test]
    fn content_json_decodes_from_null_an_object_or_json_stored_as_a_string() {
        // Given the three shapes found in real rows: null, an object, and JSON text inside a jsonb string
        let schema = parse_schema(COMMENTS_SCHEMA).unwrap();
        let cases = [
            (Value::Null, Value::Null),
            (json!(r#"{"type":"doc"}"#), json!({"type": "doc"})),
            (json!(r#""{\"type\":\"doc\"}""#), json!({"type": "doc"})),
            (json!(r#""plain words""#), json!("plain words")),
        ];
        for (raw, expected) in cases {
            let typed = typed_row(&schema, &comment_value(&raw, &Value::Null));
            assert_eq!(typed["content_json"], expected);
            assert!(Comment::decode(&typed).is_ok());
        }
    }

    #[test]
    fn int8_and_bool_follow_the_schema_like_the_ts_parser() {
        let schema = parse_schema(COMMENTS_SCHEMA).unwrap();
        let typed = typed_row(&schema, &comment_value(&Value::Null, &Value::Null));
        assert_eq!(typed["created_at"], json!(1_796_833_496_560_i64));
        assert_eq!(typed["created_by_agent"], json!(true));
        assert_eq!(typed["is_resolved"], json!(false));
        // uuid and text columns stay text even when they look numeric
        assert_eq!(typed["id"], json!("01a27114-cad0-7903-89d0-0000000000c1"));
        let comment = Comment::decode(&typed).unwrap();
        assert_eq!(
            (comment.kind, comment.created_at_ms, comment.resolved),
            (CommentKind::Approval, 1_796_833_496_560, false)
        );
    }

    #[test]
    fn a_v2_anchor_decodes_from_an_object_or_a_legacy_string() {
        let schema = parse_schema(COMMENTS_SCHEMA).unwrap();
        let anchor = json!({"v": 2, "scope": "block", "selectedText": "x",
            "start": {"blockType": "paragraph", "blockText": "x", "previousBlockText": null, "nextBlockText": null, "offset": 0},
            "end": {"blockType": "paragraph", "blockText": "x", "previousBlockText": null, "nextBlockText": null, "offset": 1}});
        for raw in [
            Value::String(anchor.to_string()),
            Value::String(Value::String(anchor.to_string()).to_string()),
        ] {
            let comment =
                Comment::decode(&typed_row(&schema, &comment_value(&Value::Null, &raw))).unwrap();
            assert_eq!(comment.anchor.unwrap().selected_text, "x");
        }
        let comment = Comment::decode(&typed_row(
            &schema,
            &comment_value(&Value::Null, &Value::Null),
        ))
        .unwrap();
        assert!(comment.anchor.is_none());
    }

    #[test]
    fn an_anchor_of_another_version_reads_as_a_legacy_thread() {
        // Given a stored anchor of the V2 shape whose v is not 2, as parseAnchorV2 refuses it
        let schema = parse_schema(COMMENTS_SCHEMA).unwrap();
        let point = json!({"blockType": "paragraph", "blockText": "x", "previousBlockText": null, "nextBlockText": null, "offset": 0});
        let anchor =
            json!({"v": 3, "scope": "block", "selectedText": "x", "start": point, "end": point});
        let comment = Comment::decode(&typed_row(
            &schema,
            &comment_value(&Value::Null, &Value::String(anchor.to_string())),
        ))
        .unwrap();
        assert!(comment.anchor.is_none());
    }

    #[test]
    fn s3_artifacts_are_remote_and_kinds_follow_the_web_extensions() {
        let schema: Schema = [("last_updated_at", "int8"), ("is_deleted", "bool")]
            .map(|(k, v)| (k.to_owned(), v.to_owned()))
            .into();
        let row = |file_name: &str, storage_type: &str| {
            let Value::Object(row) = json!({"id": "01a27114-cad0-7903-89d0-0000000000a1", "task_id": null, "file_name": file_name, "content": "",
                "content_hash": "h", "last_updated_at": "5", "is_deleted": "false", "storage_type": storage_type,
                "resource_owner_user_id": "u1"})
            else {
                unreachable!()
            };
            Artifact::decode(&typed_row(&schema, &row)).unwrap()
        };
        let mockup = row("design/Mockup.HTML", "s3");
        assert_eq!(
            (mockup.kind, mockup.body),
            (ArtifactKind::Html, ArtifactBody::Remote)
        );
        let plan = row("plan.md", "postgres");
        assert_eq!(
            (plan.kind, plan.body, plan.task_id),
            (
                ArtifactKind::Markdown,
                ArtifactBody::Inline(String::new()),
                None
            )
        );
        assert_eq!(row("shot.png", "s3").kind, ArtifactKind::Image);
        assert_eq!(row("notes.txt", "postgres").kind, ArtifactKind::Other);
    }

    fn decode_raw<T: ShapeRow>(types: &[(&str, &str)], raw: Value) -> Result<T> {
        let schema: Schema = types
            .iter()
            .map(|(column, column_type)| ((*column).to_owned(), (*column_type).to_owned()))
            .collect();
        let Value::Object(raw) = raw else {
            unreachable!()
        };
        T::decode(&typed_row(&schema, &raw))
    }

    const SESSION_TYPES: &[(&str, &str)] = &[
        ("created_at", "int8"),
        ("last_activity_at", "int8"),
        ("fast_mode", "bool"),
        ("archived", "bool"),
        ("labels", "jsonb"),
    ];

    fn session_raw(status: &str) -> Value {
        json!({"id": SESSION, "task_id": TASK, "coding_agent": "claude", "host_id": "h1",
            "title": "Fix login", "status": status, "permissions_mode": "bypass", "error_message": "boom",
            "created_at": "1796833496560", "last_activity_at": "1796833499000", "fast_mode": "f",
            "archived": "f", "labels": r#"[{"name":"rpi:plan","title":"plan"}]"#,
            "created_by": "u1", "resource_owner_user_id": "u2"})
    }

    #[test]
    fn a_full_session_row_decodes_its_status_and_millisecond_timestamps() {
        let session: Session = decode_raw(SESSION_TYPES, session_raw("needs_approval")).unwrap();
        assert_eq!(session.status, SessionStatus::NeedsApproval);
        assert_eq!(session.permissions_mode, PermissionsMode::Bypass);
        assert_eq!(
            (
                session.task_id.as_ref().map(TaskId::as_str),
                session.host_id.as_deref()
            ),
            (Some(TASK), Some("h1"))
        );
        assert_eq!(
            (session.title.as_deref(), session.error_message.as_deref()),
            (Some("Fix login"), Some("boom"))
        );
        assert_eq!(
            (session.created_at_ms, session.last_activity_at_ms),
            (1_796_833_496_560, Some(1_796_833_499_000))
        );
    }

    #[test]
    fn a_failed_sessions_error_reason_decodes_and_an_unknown_one_reads_as_none() {
        let with_reason = |reason: &str| -> Session {
            let mut raw = session_raw("failed");
            raw["error_reason"] = Value::String(reason.to_owned());
            decode_raw(SESSION_TYPES, raw).unwrap()
        };
        assert_eq!(
            with_reason("start_failed").error_reason,
            Some(SessionErrorReason::StartFailed)
        );
        assert_eq!(
            with_reason("auth_required").error_reason,
            Some(SessionErrorReason::AuthRequired)
        );
        // Given a reason a newer server added, the row still decodes and shows its message
        let newer = with_reason("quota_exceeded");
        assert_eq!(
            (newer.error_reason, newer.error_message.as_deref()),
            (None, Some("boom"))
        );
    }

    #[test]
    fn session_labels_owners_and_archived_decode_for_the_board() {
        // Given a session row with one RPI label, archived, created by one user for another
        let mut raw = session_raw("running");
        raw["archived"] = Value::String("t".into());
        let session: Session = decode_raw(SESSION_TYPES, raw.clone()).unwrap();
        assert_eq!(
            session.labels,
            [SessionLabel {
                name: "rpi:plan".into(),
                title: "plan".into()
            }]
        );
        assert!(session.archived);
        assert_eq!(
            (
                session.created_by.as_str(),
                session.resource_owner_user_id.as_str()
            ),
            ("u1", "u2")
        );
        // And null, non-list, or nameless labels read as none instead of dropping the session
        for labels in [
            Value::Null,
            json!(r#"{"name":"rpi:plan"}"#),
            json!(r#"[{"title":"no name"},{"name":7}]"#),
        ] {
            raw["labels"] = labels;
            let session: Session = decode_raw(SESSION_TYPES, raw.clone()).unwrap();
            assert!(session.labels.is_empty());
        }
    }

    #[test]
    fn a_sessions_multiplayer_window_decodes_for_prompt_access() {
        // Given a session whose creator invited one user from a start time until an expiry
        let types = [
            SESSION_TYPES,
            &[
                ("multiplayer_prompting_user_ids", "jsonb"),
                ("multiplayer_prompting_started_at", "int8"),
                ("multiplayer_prompting_expires_at", "int8"),
            ],
        ]
        .concat();
        let mut raw = session_raw("running");
        raw["multiplayer_prompting_user_ids"] = json!(r#"["u3"]"#);
        raw["multiplayer_prompting_started_at"] = json!("1796833496000");
        raw["multiplayer_prompting_expires_at"] = Value::Null;
        let session: Session = decode_raw(&types, raw.clone()).unwrap();
        assert_eq!(
            session.multiplayer_prompting,
            MultiplayerPrompting {
                user_ids: vec!["u3".into()],
                started_at_ms: Some(1_796_833_496_000),
                expires_at_ms: None,
            }
        );
        // And a row without the columns reads as nobody invited
        let session: Session = decode_raw(SESSION_TYPES, session_raw("running")).unwrap();
        assert_eq!(
            session.multiplayer_prompting,
            MultiplayerPrompting::default()
        );
    }

    #[test]
    fn a_draft_task_row_decodes_with_its_ticket_and_timestamps() {
        let task: Task = decode_raw(
            &[
                ("created_at", "int8"),
                ("updated_at", "int8"),
                ("archived", "bool"),
                ("is_draft", "bool"),
            ],
            json!({"id": TASK, "name": "Fix login", "slug": null, "archived": "f", "is_draft": "t",
                "resource_owner_user_id": "u1", "created_by": "u1", "created_at": "1796833496560",
                "updated_at": "1796833499000", "default_working_directory": "/work",
                "ticket_id": "ENG-1", "ticket_description": null, "ticket_provider": "linear",
                "workflow_type": "outline_only"}),
        )
        .unwrap();
        assert!(task.is_draft && !task.archived);
        assert_eq!(
            (
                task.slug,
                task.ticket_id.as_deref(),
                task.ticket_provider.as_deref()
            ),
            (None, Some("ENG-1"), Some("linear"))
        );
        assert_eq!(
            (task.created_at_ms, task.updated_at_ms),
            (1_796_833_496_560, 1_796_833_499_000)
        );
        assert_eq!(task.default_working_directory.as_deref(), Some("/work"));
    }

    #[test]
    fn an_agent_slash_commands_row_decodes_its_reported_lists() {
        // Given a host-level row whose jsonb columns parsed to arrays
        let Value::Object(row) = json!({
            "user_id": "u1", "host_id": "h1", "agent": "claude", "workspace_path": "",
            "commands": [{"name": "compact", "description": "Compact the conversation"}],
            "skills": [{"name": "grill-me", "scope": "user"}],
            "updated_at": 1
        }) else {
            unreachable!()
        };
        let decoded = ReportedCommands::decode(&row).unwrap();
        assert_eq!(decoded.workspace_path, "");
        assert_eq!(
            decoded.commands[0].description.as_deref(),
            Some("Compact the conversation")
        );
        assert_eq!(
            decoded.skills,
            [Reported {
                name: "grill-me".into(),
                description: None,
                scope: Some("user".into())
            }]
        );
        // And a list that is not one is a decode error that names its column
        let mut broken = row.clone();
        broken.insert("skills".into(), json!("not a list"));
        assert!(
            matches!(ReportedCommands::decode(&broken), Err(DecodeError { detail, .. }) if detail.starts_with("skills"))
        );
    }

    #[test]
    fn null_session_columns_decode_as_none() {
        // Given a session detached from its task (`task_id` set null on task delete), untitled and without an error
        let mut raw = session_raw("ready_for_input");
        for column in ["task_id", "title", "error_message"] {
            raw[column] = Value::Null;
        }
        let session: Session = decode_raw(SESSION_TYPES, raw).unwrap();
        assert_eq!(
            (session.task_id, session.title, session.error_message),
            (None, None, None)
        );
        assert_eq!(session.status, SessionStatus::ReadyForInput);
    }

    #[test]
    fn a_session_row_whose_id_is_not_a_uuid_does_not_decode() {
        let mut raw = session_raw("running");
        raw["id"] = json!("s1");
        // When it decodes, then it is a decode error naming the sessions row, so the follower
        // can skip it while the shape stays live
        let error = decode_raw::<Session>(SESSION_TYPES, raw).unwrap_err();
        assert_eq!(error.what, Session::WHAT);
        // And an uppercase UUID decodes to the same id as its lowercase form
        let mut raw = session_raw("running");
        raw["id"] = json!(SESSION.to_uppercase());
        let session: Session = decode_raw(SESSION_TYPES, raw).unwrap();
        assert_eq!(session.id.as_str(), SESSION);
    }

    #[test]
    fn permissions_modes_decode_and_an_unknown_one_reads_as_default() {
        // Given rows in each mode the server sends, and one a newer server might add
        for (stored, mode) in [
            ("default", PermissionsMode::Default),
            ("accept_edits", PermissionsMode::AcceptEdits),
            ("auto", PermissionsMode::Auto),
            ("bypass", PermissionsMode::Bypass),
            ("ask_twice", PermissionsMode::Default),
        ] {
            let mut raw = session_raw("running");
            raw["permissions_mode"] = Value::String(stored.into());
            // Then each decodes, and the unknown one is not taken for bypass
            let session: Session = decode_raw(SESSION_TYPES, raw).unwrap();
            assert_eq!(session.permissions_mode, mode, "{stored}");
        }
    }

    #[test]
    fn statuses_a_newer_server_adds_decode_instead_of_dropping_the_row() {
        let session: Session = decode_raw(SESSION_TYPES, session_raw("paused_for_review")).unwrap();
        assert_eq!(session.status, SessionStatus::Running);

        let approval: Approval = decode_raw(
            &[("created_at", "int8"), ("tool_input", "jsonb")],
            json!({"id": APPROVAL, "session_id": SESSION, "tool_use_id": null, "tool_name": null,
                "tool_input": null, "status": "expired", "created_at": "7"}),
        )
        .unwrap();
        assert_eq!(approval.status, ApprovalStatus::Denied);

        let queued: QueuedMessage = decode_raw(
            &[("created_at", "int8")],
            json!({"id": QUEUED, "session_id": SESSION, "content": "hi", "status": "cancelled",
                "author_display_name": null, "created_at": "7"}),
        )
        .unwrap();
        assert_eq!(queued.status, QueuedMessageStatus::Delivered);

        let event: ConversationEvent = decode_raw(
            &[("created_at", "int8")],
            json!({"id": "e1", "session_id": SESSION, "event_type": "compaction", "role": "tool",
                "created_at": "7"}),
        )
        .unwrap();
        assert_eq!(
            (event.event_type, event.role),
            (EventType::System, Role::System)
        );
    }

    #[test]
    fn a_tool_call_event_parses_its_jsonb_input_and_keeps_nulls_as_none() {
        let event: ConversationEvent = decode_raw(
            &[
                ("created_at", "int8"),
                ("tool_input_json", "jsonb"),
                ("run_index", "int4"),
            ],
            json!({"id": "e1", "session_id": SESSION, "event_type": "tool_call", "role": "assistant",
                "content": null, "tool_call_id": "toolu_1", "tool_name": "Write",
                "tool_input_json": r#"{"file_path":"/w/plan.md"}"#, "parent_tool_use_id": null,
                "tool_result_for_id": null, "tool_result_content": null,
                "approval_id": APPROVAL, "user_name": null, "run_index": "2",
                "created_at": "1796833496560"}),
        )
        .unwrap();
        assert_eq!(
            (event.event_type, event.role),
            (EventType::ToolCall, Role::Assistant)
        );
        assert_eq!(
            event.tool_input_json,
            Some(json!({"file_path": "/w/plan.md"}))
        );
        assert_eq!(
            (
                event.tool_call_id.as_deref(),
                event.approval_id.as_ref().map(ApprovalId::as_str)
            ),
            (Some("toolu_1"), Some(APPROVAL))
        );
        assert_eq!((event.content, event.user_name), (None, None));
        assert_eq!(event.created_at_ms, 1_796_833_496_560);
    }

    #[test]
    fn a_pending_approval_and_a_pending_queued_message_decode_fully() {
        let approval: Approval = decode_raw(
            &[("created_at", "int8"), ("tool_input", "jsonb")],
            json!({"id": APPROVAL, "session_id": SESSION, "tool_use_id": "toolu_1", "tool_name": "Bash",
                "tool_input": r#"{"command":"ls"}"#, "status": "pending", "created_at": "7"}),
        )
        .unwrap();
        assert_eq!(approval.status, ApprovalStatus::Pending);
        assert_eq!(approval.tool_input, Some(json!({"command": "ls"})));

        let queued: QueuedMessage = decode_raw(
            &[("created_at", "int8"), ("deliver_on_interrupt", "bool")],
            json!({"id": QUEUED, "session_id": SESSION, "content": "also add tests", "status": "pending",
                "author_display_name": "Ana", "deliver_on_interrupt": "f", "created_at": "7"}),
        )
        .unwrap();
        assert_eq!(
            (queued.status, queued.author_display_name.as_deref()),
            (QueuedMessageStatus::Pending, Some("Ana"))
        );
    }

    #[test]
    fn a_session_host_row_decodes_keyed_by_host_and_user() {
        let types = [("last_seen", "int8")];
        let row: SessionHost = decode_raw(
            &types,
            json!({"host_id": "h1", "user_id": "u1", "host_name": "studio", "status": "offline",
                "last_seen": "1796833496560", "update_state": "installing"}),
        )
        .unwrap();
        assert_eq!(
            (
                row.key.as_str(),
                row.online,
                row.last_seen_ms,
                row.installing_update
            ),
            ("h1/u1", false, 1_796_833_496_560, true)
        );
        // Given a row whose update finished, it is not installing
        let row: SessionHost = decode_raw(
            &types,
            json!({"host_id": "h1", "user_id": "u1", "host_name": null, "status": "online",
                "last_seen": "1", "update_state": null}),
        )
        .unwrap();
        assert_eq!((row.online, row.installing_update), (true, false));
    }

    #[test]
    fn host_online_follows_the_status_enum() {
        let host = |status: &str| -> Host {
            decode_raw(
                &[("last_seen", "int8"), ("status", "online_host_status")],
                json!({"host_id": "h1", "user_id": "u1", "host_name": null, "status": status,
                    "daemon_version": "0.9.0", "last_seen": "1796833496560"}),
            )
            .unwrap()
        };
        let online = host("online");
        assert!(online.online);
        assert_eq!(
            (
                online.host_name,
                online.daemon_version.as_deref(),
                online.last_seen_ms
            ),
            (None, Some("0.9.0"), 1_796_833_496_560)
        );
        assert!(!host("offline").online);
    }

    #[test]
    fn host_supported_models_parse_from_jsonb_or_stay_unread() {
        let host = |catalog: &str| -> Host {
            decode_raw(
                &[("last_seen", "int8"), ("supported_models", "jsonb")],
                json!({"host_id": "h1", "user_id": "u1", "status": "online", "last_seen": "1",
                    "supported_models": catalog}),
            )
            .unwrap()
        };
        // Given a probed catalog, then its ok providers' models are read
        let probed = host(
            r#"{"probedAt": 1, "codex": {"status": "unavailable", "reason": "x", "models": []},
            "anthropic": {"status": "ok", "models": [{"provider": "anthropic", "value": "opus",
            "label": "Opus", "isDefault": true, "hidden": false, "effortLevels": ["high"],
            "supportsFastMode": false, "supportsAutoMode": true}]}}"#,
        );
        let catalog = probed.supported_models.expect("catalog parses");
        assert!(matches!(
            &catalog.anthropic,
            crate::models::HostModelCatalogProviderResult::Ok { models } if models[0].value == "opus"
        ));
        // Given a catalog in a shape this client does not know, then the host still decodes
        assert!(host(r#"{"probedAt": "soon"}"#).supported_models.is_none());
    }

    #[test]
    fn a_missing_required_column_is_a_decode_error() {
        let mut raw = session_raw("running");
        raw.as_object_mut().unwrap().remove("status");
        assert!(decode_raw::<Session>(SESSION_TYPES, raw).is_err());

        let event = json!({"id": "e1", "event_type": "message", "role": "user", "created_at": "7"});
        assert!(decode_raw::<ConversationEvent>(&[("created_at", "int8")], event).is_err());

        let host = json!({"host_id": "h1", "user_id": "u1", "status": "online", "last_seen": null});
        assert!(decode_raw::<Host>(&[("last_seen", "int8")], host).is_err());
    }

    #[test]
    fn a_mirror_host_is_read_from_the_array_column() {
        assert!(mirrors_only(Some("{attachedSessionsOnly}")));
        assert!(mirrors_only(Some("{\"x\",\"attachedSessionsOnly\"}")));
        assert!(!mirrors_only(Some("{attachedSessionsOnlyNot}")));
        assert!(!mirrors_only(Some("{}")));
        assert!(!mirrors_only(None));
    }
}
