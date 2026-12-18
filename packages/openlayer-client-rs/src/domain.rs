//! openlayer rows as the client sees them, decoded from shape values.
//!
//! Ids that name a write target or a shape route are newtypes over a validated UUID string,
//! so a `TaskId` cannot stand where a `SessionId` belongs and a scoped route can never get
//! the proxy's non-UUID 400. Join keys used only inside the fold stay `String`.

use serde::{Deserialize, Serialize};

/// The id was not a UUID. Raised at the boundary that parses it (shape row, CLI argument).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{kind} is not a UUID: {value:?}")]
pub struct IdError {
    pub kind: &'static str,
    pub value: String,
}

macro_rules! uuid_id {
    ($(#[$doc:meta])* $name:ident) => {
        $(#[$doc])*
        #[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
        #[serde(transparent)]
        pub struct $name(String);

        impl $name {
            /// Parses at a boundary; the stored form is the lowercase hyphenated UUID.
            pub fn parse(value: &str) -> Result<Self, IdError> {
                uuid::Uuid::parse_str(value)
                    .map(|id| Self(id.hyphenated().to_string()))
                    .map_err(|_| IdError { kind: stringify!($name), value: value.to_owned() })
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl From<uuid::Uuid> for $name {
            fn from(id: uuid::Uuid) -> Self {
                Self(id.hyphenated().to_string())
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(&self.0)
            }
        }

        /// Fixtures name rows `"s1"`; production code parses.
        #[cfg(any(test, feature = "parity"))]
        impl From<&str> for $name {
            fn from(value: &str) -> Self {
                Self(value.to_owned())
            }
        }

        #[cfg(any(test, feature = "parity"))]
        impl From<String> for $name {
            fn from(value: String) -> Self {
                Self(value)
            }
        }

        /// Goldens list ids as strings.
        #[cfg(any(test, feature = "parity"))]
        impl PartialEq<String> for $name {
            fn eq(&self, other: &String) -> bool {
                &self.0 == other
            }
        }
    };
}

uuid_id!(
    /// `tasks.id`.
    TaskId
);
uuid_id!(
    /// `sessions.id`.
    SessionId
);
uuid_id!(
    /// `approvals.id`.
    ApprovalId
);

uuid_id!(
    /// `artifacts.id`. A write target (comments, delivery), so a UUID newtype (ADR 0016).
    ArtifactId
);
uuid_id!(
    /// `artifact_comments.id`. Client-minted for creates, so row presence confirms (ADR 0016).
    CommentId
);

/// A Postgres transaction id (`xid8`), returned by writes and echoed in shape messages.
/// Kept as `u64`: the web's `Number()` loses precision above 2^53.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct TxId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactKind {
    Markdown,
    Html,
    Image,
    Other,
}

/// Where the bytes live. Binary artifacts and HTML mockups sit in S3 with an empty
/// `content` column and are fetched through a presigned URL from the API.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArtifactBody {
    Inline(String),
    Remote,
}

#[derive(Debug, Clone)]
pub struct Artifact {
    pub id: ArtifactId,
    pub task_id: Option<TaskId>,
    pub file_name: String,
    pub kind: ArtifactKind,
    pub body: ArtifactBody,
    /// ohash for Postgres-stored content, sha256 hex for S3-stored content.
    pub content_hash: String,
    pub last_updated_at_ms: i64,
    pub is_deleted: bool,
    /// The task owner, who may comment and resolve (`task-permissions`, owner half).
    pub resource_owner_user_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CommentKind {
    Comment,
    Approval,
    Deletion,
}

#[derive(Debug, Clone)]
pub struct Comment {
    pub id: CommentId,
    pub artifact_id: ArtifactId,
    pub parent_id: Option<CommentId>,
    pub kind: CommentKind,
    pub content_text: String,
    /// The web's `commentAuthorKey`: `created_by_user_id`, else `anonymous_author_id`, else the
    /// comment's own id. The feedback export keys display names by it.
    pub author_key: String,
    /// The guest name, or `Agent` for an agent row, as decoded. A review names the signed-in
    /// user's own rows with their display name, as the web's member lookup does; other members
    /// export as `Unknown` until the TUI reads member names.
    pub author_display_name: Option<String>,
    /// `None` for legacy (V1) threads, which the TUI shows but never creates.
    pub anchor: Option<crate::document::AnchorV2>,
    pub resolved: bool,
    pub is_deleted: bool,
    pub created_at_ms: i64,
}

pub type EventId = String;
pub type QueuedMessageId = String;
/// The daemon's host id, a UUID kept as text in `online_hosts.host_id`.
pub type HostId = String;

/// `sessions.status`, the 13 values in `packages/schemas/src/effect/session/session-status.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionStatus {
    ReadyForLaunch,
    WaitingForWorkspace,
    Draft,
    Launching,
    Running,
    Failed,
    ReadyForInput,
    NeedsApproval,
    WaitingForUsageLimit,
    InterruptRequested,
    Interrupted,
    Resuming,
    Lost,
}

/// `sessions.permissions_mode`: how much the agent may do without asking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PermissionsMode {
    #[default]
    Default,
    AcceptEdits,
    Auto,
    /// Never asks for approval.
    Bypass,
}

#[derive(Debug, Clone)]
pub struct Session {
    pub id: SessionId,
    pub task_id: Option<TaskId>,
    pub coding_agent: String,
    pub host_id: Option<HostId>,
    pub title: Option<String>,
    /// The agent's summary and the first prompt, which name a session with no title.
    pub summary: Option<String>,
    pub prompt: Option<String>,
    pub status: SessionStatus,
    pub permissions_mode: PermissionsMode,
    pub error_message: Option<String>,
    /// `sessions.error_reason`: why it failed, when the daemon knew. `None` shows
    /// `error_message` as it is.
    pub error_reason: Option<SessionErrorReason>,
    pub created_at_ms: i64,
    pub last_activity_at_ms: Option<i64>,
    /// Where the agent runs on its host, for the slash commands reported there (ADR-48).
    pub working_directory: Option<String>,
    /// The RPI phases the session worked in, which place its task on the board (ADR-54).
    pub labels: Vec<SessionLabel>,
    pub archived: bool,
    pub created_by: String,
    pub resource_owner_user_id: String,
    /// The model the user picked, as the web's picker stores it (an alias or a full id).
    pub model: Option<String>,
    /// The model the agent reported running, when it differs from `model`.
    pub resolved_model: Option<String>,
    pub provider: Option<String>,
    pub effort: Option<String>,
    pub fast_mode: bool,
    /// Tokens in the context window after the last turn; `None` before the agent reports any.
    pub context_window_tokens: Option<i64>,
    /// The window the agent reported, which the web prefers over its own table when valid.
    pub context_window_limit: Option<i64>,
    pub multiplayer_prompting: MultiplayerPrompting,
}

/// `SESSION_ERROR_REASONS` in packages/schemas/src/effect/session/session-error-reason.ts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionErrorReason {
    AuthRequired,
    StartFailed,
}

impl SessionErrorReason {
    /// A reason a newer server adds reads as none, so its message shows as it is.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "auth_required" => Some(Self::AuthRequired),
            "start_failed" => Some(Self::StartFailed),
            _ => None,
        }
    }
}

/// `sessions.multiplayer_prompting_*`: whom the session's creator lets prompt it, and when.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MultiplayerPrompting {
    pub user_ids: Vec<String>,
    pub started_at_ms: Option<i64>,
    pub expires_at_ms: Option<i64>,
}

impl Session {
    /// The web's `resolveSessionErrorReason`: the saved reason, else a start failure for a
    /// session that failed before `error_reason` existed and carries only the old message.
    pub fn resolved_error_reason(&self) -> Option<SessionErrorReason> {
        self.error_reason.or_else(|| {
            self.error_message
                .as_deref()
                .is_some_and(|message| message.contains("Unable to locate coding agent session ID"))
                .then_some(SessionErrorReason::StartFailed)
        })
    }

    /// The name the web's session table shows: the title, then the summary, then the first
    /// prompt (`SessionTableRow.tsx`); `None` when all are empty, which the web shows as "No title".
    pub fn display_title(&self) -> Option<&str> {
        [&self.title, &self.summary, &self.prompt]
            .into_iter()
            .filter_map(Option::as_deref)
            .find(|text| !text.is_empty())
    }
}

/// One entry of `sessions.labels`, such as `{ name: "rpi:plan", title: "plan" }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionLabel {
    pub name: String,
    pub title: String,
}

impl SessionLabel {
    /// Decodes a `sessions.labels` value entry by entry, skipping entries without a string name,
    /// as the web's label schemas do; it reads labels by name, so a bad title does not hide one.
    pub fn decode_list(labels: serde_json::Value) -> Vec<Self> {
        let serde_json::Value::Array(entries) = labels else {
            return Vec::new();
        };
        entries
            .iter()
            .filter_map(|entry| {
                Some(Self {
                    name: entry.get("name")?.as_str()?.to_owned(),
                    title: entry
                        .get("title")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                })
            })
            .collect()
    }
}

/// One `tasks` row the user can see, with the columns Home reads (ADR-54).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Task {
    pub id: TaskId,
    pub name: String,
    pub slug: Option<String>,
    pub archived: bool,
    /// Saved from the web launcher but never launched; only its owner sees it in Home.
    pub is_draft: bool,
    pub resource_owner_user_id: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub default_working_directory: Option<String>,
    pub ticket_id: Option<String>,
    pub ticket_description: Option<String>,
    pub ticket_provider: Option<String>,
    pub workflow_type: Option<String>,
    pub worktree_timing: Option<String>,
    /// The owner's switches; other users read them through their `TaskUserSettings` overrides.
    pub auto_advance: AutoAdvanceFlags,
}

/// The five `auto_advance_*` columns, on `tasks` and as per-user overrides on `task_user_settings`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AutoAdvanceFlags {
    pub questions_to_research: bool,
    pub research_to_design: bool,
    pub after_plan: bool,
    pub worktree_to_implementation: bool,
    pub implementation_to_pr: bool,
}

/// One `task_user_settings` row: a non-owner's overrides of the task's switches.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskUserSettings {
    pub id: String,
    pub task_id: TaskId,
    pub user_id: String,
    pub auto_advance: AutoAdvanceFlags,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventType {
    Message,
    ToolCall,
    ToolResult,
    Thinking,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    User,
    Assistant,
    System,
}

/// One saved `conversation_events` row: a whole content block (S8 section 2).
#[derive(Debug, Clone)]
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub struct ConversationEvent {
    pub id: EventId,
    pub session_id: SessionId,
    pub event_type: EventType,
    pub role: Role,
    pub content: Option<String>,
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
    pub tool_input_json: Option<serde_json::Value>,
    pub parent_tool_use_id: Option<String>,
    pub tool_result_for_id: Option<String>,
    pub tool_result_content: Option<String>,
    pub approval_id: Option<ApprovalId>,
    pub user_name: Option<String>,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueuedMessageStatus {
    Pending,
    Delivered,
}

#[derive(Debug, Clone)]
pub struct QueuedMessage {
    pub id: QueuedMessageId,
    pub session_id: SessionId,
    pub content: String,
    pub status: QueuedMessageStatus,
    pub author_display_name: Option<String>,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalStatus {
    Pending,
    Approved,
    Denied,
}

/// The answer to a tool approval (`approvals.resolve`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Approve,
    Deny,
}

#[derive(Debug, Clone)]
pub struct Approval {
    pub id: ApprovalId,
    pub session_id: SessionId,
    pub tool_use_id: Option<String>,
    pub tool_name: Option<String>,
    pub tool_input: Option<serde_json::Value>,
    pub status: ApprovalStatus,
    pub created_at_ms: i64,
}

impl Approval {
    /// The part of the tool's input a person decides on: the command, else the file or URL,
    /// else the whole input as JSON.
    pub fn input_summary(&self) -> Option<String> {
        let input = self.tool_input.as_ref()?;
        Some(
            ["command", "file_path", "path", "url", "pattern"]
                .iter()
                .find_map(|key| input.get(*key).and_then(|v| v.as_str()).map(str::to_owned))
                .unwrap_or_else(|| input.to_string()),
        )
    }
}

/// One `online_hosts` registration behind a session the user can see, through the columns
/// `/v3/session-hosts` sends (`sessionHostSelectSchema`). Keyed by host and user, as the
/// table is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionHost {
    /// `host_id/user_id`, the shape's composite key.
    pub(crate) key: String,
    pub host_id: HostId,
    pub user_id: String,
    pub host_name: Option<String>,
    /// `status = 'online'`, as the daemon last recorded it.
    pub online: bool,
    pub last_seen_ms: i64,
    /// `update_state = 'installing'`: the daemon is replacing itself.
    pub installing_update: bool,
}

/// Whether a session's host can take its messages now: the web's `deriveSessionHostState`.
/// The web's `starting` state needs a daemon on this device, which the TUI never launches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostState {
    Online,
    Updating,
    Offline,
}

/// An update that has not reported for this long is stalled (`isHostUpdateStalled`).
const UPDATE_STALLED_AFTER_MS: i64 = 5 * 60_000;

impl SessionHost {
    /// `deriveHostState` then `deriveSessionHostState`, for a registration that exists; a
    /// missing one is offline (`removed`). A session reads a stale host that last recorded
    /// itself online as online, so the 30 s staleness of `getHostStatus` never decides here.
    pub fn state(&self, now_ms: i64) -> HostState {
        if self.installing_update && now_ms - self.last_seen_ms < UPDATE_STALLED_AFTER_MS {
            HostState::Updating
        } else if self.online {
            HostState::Online
        } else {
            HostState::Offline
        }
    }

    /// The web's host label: the name, else the first six characters of the id.
    pub fn label(&self) -> &str {
        self.host_name
            .as_deref()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| self.host_id.get(..6).unwrap_or(&self.host_id))
    }
}

/// A member of the user's organization, from `organization.members.list`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    pub id: String,
    /// First and last name, else the email, as the web names a member everywhere.
    pub name: String,
}

/// One `online_hosts` row the user can see.
#[derive(Debug, Clone)]
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub struct Host {
    pub host_id: HostId,
    pub host_name: Option<String>,
    pub online: bool,
    pub daemon_version: Option<String>,
    pub last_seen_ms: i64,
    /// The models the host's runtimes reported; `None` before a probe or when it does not parse.
    pub supported_models: Option<crate::models::HostModelCatalog>,
}

#[cfg(test)]
mod display_title_tests {
    use super::*;

    fn session(title: Option<&str>, summary: Option<&str>, prompt: Option<&str>) -> Session {
        Session {
            id: "s1".into(),
            task_id: None,
            coding_agent: "claude".into(),
            host_id: None,
            title: title.map(Into::into),
            summary: summary.map(Into::into),
            prompt: prompt.map(Into::into),
            status: SessionStatus::ReadyForInput,
            permissions_mode: PermissionsMode::Default,
            error_message: None,
            error_reason: None,
            created_at_ms: 0,
            last_activity_at_ms: None,
            working_directory: None,
            labels: Vec::new(),
            archived: false,
            created_by: String::new(),
            resource_owner_user_id: String::new(),
            model: None,
            resolved_model: None,
            provider: None,
            effort: None,
            fast_mode: false,
            context_window_tokens: None,
            context_window_limit: None,
            multiplayer_prompting: MultiplayerPrompting::default(),
        }
    }

    #[test]
    fn a_session_that_failed_before_error_reasons_existed_reads_as_a_start_failure() {
        let failed = |reason, message: Option<&str>| Session {
            error_reason: reason,
            error_message: message.map(Into::into),
            ..session(None, None, None)
        };
        assert_eq!(
            failed(
                None,
                Some("Error: Unable to locate coding agent session ID after 30s")
            )
            .resolved_error_reason(),
            Some(SessionErrorReason::StartFailed)
        );
        assert_eq!(
            failed(
                Some(SessionErrorReason::AuthRequired),
                Some("Not logged in")
            )
            .resolved_error_reason(),
            Some(SessionErrorReason::AuthRequired)
        );
        assert_eq!(failed(None, Some("boom")).resolved_error_reason(), None);
    }

    #[test]
    fn a_host_installing_an_update_reads_as_updating_until_the_update_stalls() {
        let host = |online: bool, installing_update: bool, last_seen_ms: i64| SessionHost {
            key: "h/u".into(),
            host_id: "0193abcdef".into(),
            user_id: "u".into(),
            host_name: None,
            online,
            last_seen_ms,
            installing_update,
        };
        let now = 10 * 60_000;
        assert_eq!(
            host(false, true, now - 60_000).state(now),
            HostState::Updating
        );
        // Given an update silent for five minutes, the recorded status decides
        assert_eq!(
            host(true, true, now - 5 * 60_000).state(now),
            HostState::Online
        );
        assert_eq!(
            host(false, true, now - 5 * 60_000).state(now),
            HostState::Offline
        );
        // Given no name, the label is the first six characters of the id
        assert_eq!(host(true, false, now).label(), "0193ab");
    }

    #[test]
    fn a_session_is_named_by_its_title_then_summary_then_first_prompt_as_on_the_web() {
        assert_eq!(
            session(Some("Plan"), Some("s"), Some("p")).display_title(),
            Some("Plan")
        );
        // Given an empty title, which the web's `||` skips like a missing one
        assert_eq!(
            session(Some(""), Some("Summary"), Some("p")).display_title(),
            Some("Summary")
        );
        assert_eq!(
            session(None, None, Some("continue")).display_title(),
            Some("continue")
        );
        assert_eq!(session(None, Some(""), Some("")).display_title(), None);
    }
}
