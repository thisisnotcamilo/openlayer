//! The pure fold from synced rows to what the session pane shows.
//!
//! The fold must match the web's for every event kind on the replay corpus (ADR-44,
//! criterion 4); a golden produced by the web's own code checks it.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::domain::{
    Approval, ApprovalStatus, Artifact, ArtifactId, ConversationEvent, EventId, EventType,
    QueuedMessage, QueuedMessageStatus, Role, Session, SessionStatus,
};
use crate::sessions::live::{LiveBlockKind, LiveText};

/// Everything the fold reads. Rows come straight from the shape snapshots.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
#[derive(Clone, Copy)]
pub struct FoldInput<'a> {
    pub session: Option<&'a Session>,
    pub events: &'a [ConversationEvent],
    pub queued: &'a [QueuedMessage],
    pub approvals: &'a [Approval],
    /// The task's artifacts, to link tool calls by `tool_input_json.file_path` (ADR-42).
    pub artifacts: &'a [Artifact],
    /// In-progress blocks from the stream; a block whose saved row exists is dropped.
    pub live: Option<&'a LiveText>,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub struct Transcript {
    pub status: Option<SessionStatus>,
    /// In display order: `created_at`, then id.
    pub items: Vec<TranscriptItem>,
    /// Pending queued messages, without those whose event already exists (S8 section 3).
    pub queued: Vec<QueuedMessage>,
    /// Every approval still waiting, oldest first. An approval can wait with no event linked to it
    /// (a subagent's call is saved only when it finishes), so the shell cannot rely on `items`.
    pub pending_approvals: Vec<Approval>,
    /// Bumped on every fold, so the shell can skip unchanged frames.
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum TranscriptItem {
    User {
        id: EventId,
        text: String,
        author: Option<String>,
    },
    Assistant {
        id: EventId,
        text: String,
        /// Still arriving on the stream, not yet saved.
        live: bool,
    },
    Thinking {
        id: EventId,
        text: String,
        live: bool,
    },
    Tool(ToolCall),
    System {
        id: EventId,
        text: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToolCall {
    pub id: EventId,
    pub tool_call_id: Option<String>,
    pub name: String,
    pub input: Value,
    pub outcome: ToolOutcome,
    /// The user denied this call's approval. Kept apart from `outcome`, which follows the web's
    /// fold: there a denied call that got a result is done, so the denial would be lost.
    pub denied: bool,
    /// The artifact this call wrote or read, when its path matches one of the task's.
    pub artifact: Option<ArtifactRef>,
    /// Calls a subagent made inside this one (`parent_tool_use_id`).
    pub children: Vec<ToolCall>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ToolOutcome {
    Running,
    /// Waiting for the user; answered through `SessionFollow::answer`.
    NeedsApproval {
        approval: crate::domain::ApprovalId,
        status: ApprovalStatus,
    },
    Done {
        result: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtifactRef {
    pub artifact: ArtifactId,
    pub file_name: String,
    pub change: ArtifactChange,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactChange {
    Created,
    Edited,
    Read,
}

/// The web's grouping of a task's artifacts beside one session (S9).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub struct ArtifactGroups {
    pub created: Vec<ArtifactId>,
    pub edited: Vec<ArtifactId>,
    pub source: Vec<ArtifactId>,
    pub unreferenced: Vec<ArtifactId>,
}

/// Folds a session's rows the way the web's `useSessionEvents` and conversation rows do.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub fn fold(input: FoldInput<'_>, revision: u64) -> Transcript {
    let saved: HashSet<&str> = input.events.iter().map(|e| e.id.as_str()).collect();

    // The web sorts by `created_at` because forks copy history rows with their old timestamps,
    // and hides `system` rows other than compaction boundaries before anything else.
    let mut events: Vec<&ConversationEvent> = input
        .events
        .iter()
        .filter(|e| e.event_type != EventType::System || is_compaction(e))
        .collect();
    events.sort_by(|a, b| (a.created_at_ms, &a.id).cmp(&(b.created_at_ms, &b.id)));

    let completed: HashSet<&str> = events
        .iter()
        .filter(|e| e.event_type == EventType::ToolResult)
        .filter_map(|e| e.tool_result_for_id.as_deref().filter(|id| !id.is_empty()))
        .collect();
    let approvals: HashMap<&str, &Approval> = input
        .approvals
        .iter()
        .filter_map(|a| Some((a.tool_use_id.as_deref().filter(|id| !id.is_empty())?, a)))
        .collect();
    let mut children: HashMap<&str, Vec<&ConversationEvent>> = HashMap::new();
    for event in &events {
        if let Some(parent) = event.parent_tool_use_id.as_deref() {
            children.entry(parent).or_default().push(event);
        }
    }
    let artifacts = live_artifacts(input.artifacts);
    let folder = Folder {
        completed,
        approvals,
        results: tool_results(&events),
        children,
        artifacts,
    };

    let mut items: Vec<TranscriptItem> = events
        .iter()
        .filter(|e| e.parent_tool_use_id.is_none() && e.event_type != EventType::ToolResult)
        .filter(|e| {
            // Only top-level skill prompts are hidden; the web keeps them inside subagents.
            !(e.event_type == EventType::Message
                && e.role == Role::User
                && is_synthetic_skill_prompt(e.content.as_deref()))
        })
        .map(|e| folder.item(e))
        .collect();

    if let Some(live) = input.live {
        let blocks = live
            .blocks
            .iter()
            .filter(|b| !saved.contains(b.conversation_event_id.as_str()));
        items.extend(blocks.map(|b| match b.kind {
            LiveBlockKind::Text => TranscriptItem::Assistant {
                id: b.conversation_event_id.clone(),
                text: b.text.clone(),
                live: true,
            },
            LiveBlockKind::Thinking => TranscriptItem::Thinking {
                id: b.conversation_event_id.clone(),
                text: b.text.clone(),
                live: true,
            },
        }));
    }

    let mut queued: Vec<QueuedMessage> = input
        .queued
        .iter()
        .filter(|m| m.status == QueuedMessageStatus::Pending && !saved.contains(m.id.as_str()))
        .cloned()
        .collect();
    queued.sort_by_key(|m| m.created_at_ms);

    let mut pending_approvals: Vec<Approval> = input
        .approvals
        .iter()
        .filter(|a| a.status == ApprovalStatus::Pending)
        .cloned()
        .collect();
    pending_approvals.sort_by(|a, b| (a.created_at_ms, &a.id).cmp(&(b.created_at_ms, &b.id)));

    Transcript {
        status: input.session.map(|s| s.status),
        items,
        queued,
        pending_approvals,
        revision,
    }
}

/// Classes the task's live artifacts by this transcript's file operations, newest first in
/// each group, as the session's artifact list does (S9 section 4).
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub fn artifact_groups(transcript: &Transcript, artifacts: &[Artifact]) -> ArtifactGroups {
    fn collect(call: &ToolCall, ops: &mut HashMap<String, Vec<Operation>>) {
        for (key, op) in operations(&call.name, &call.input) {
            ops.entry(key).or_default().push(op);
        }
        for child in &call.children {
            collect(child, ops);
        }
    }
    let mut ops = HashMap::new();
    for item in &transcript.items {
        if let TranscriptItem::Tool(call) = item {
            collect(call, &mut ops);
        }
    }

    let mut groups = ArtifactGroups::default();
    for artifact in live_artifacts(artifacts) {
        let categories = ops
            .get(&normalize_spaces(&artifact.file_name))
            .map(|ops| categorize(ops))
            .unwrap_or_default();
        if categories == Categories::default() {
            groups.unreferenced.push(artifact.id.clone());
        }
        for (member, group) in [
            (categories.new, &mut groups.created),
            (categories.edited, &mut groups.edited),
            (categories.source, &mut groups.source),
        ] {
            if member {
                group.push(artifact.id.clone());
            }
        }
    }
    groups
}

#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
struct Folder<'a> {
    completed: HashSet<&'a str>,
    approvals: HashMap<&'a str, &'a Approval>,
    results: HashMap<&'a str, Option<&'a str>>,
    children: HashMap<&'a str, Vec<&'a ConversationEvent>>,
    artifacts: Vec<&'a Artifact>,
}

impl<'a> Folder<'a> {
    /// The row `WiredConversationEventRow` draws: compaction first, then tool call, user,
    /// assistant (thinking when it opens with `<thinking>`), and a bare header otherwise.
    #[cfg_attr(
        not(feature = "parity"),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    fn item(&self, event: &'a ConversationEvent) -> TranscriptItem {
        let id = event.id.clone();
        let text = event.content.clone().unwrap_or_default();
        if event.event_type == EventType::ToolCall {
            return TranscriptItem::Tool(self.call(event, &mut Vec::new()));
        }
        if is_compaction(event) {
            return TranscriptItem::System { id, text };
        }
        match event.role {
            Role::User => TranscriptItem::User {
                id,
                text,
                author: event.user_name.clone(),
            },
            Role::Assistant
                if event.event_type == EventType::Thinking || text.starts_with("<thinking>") =>
            {
                TranscriptItem::Thinking {
                    id,
                    text,
                    live: false,
                }
            }
            Role::Assistant => TranscriptItem::Assistant {
                id,
                text,
                live: false,
            },
            Role::System => TranscriptItem::System { id, text },
        }
    }

    /// `ancestors` stops a row that names itself, directly or not, as its own parent.
    #[cfg_attr(
        not(feature = "parity"),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    fn call(&self, event: &'a ConversationEvent, ancestors: &mut Vec<&'a str>) -> ToolCall {
        let tool_id = event.tool_call_id.as_deref();
        let input = tool_input(event.tool_input_json.as_ref());
        let approval = tool_id.and_then(|id| self.approvals.get(id));
        let done = tool_id.is_some_and(|id| self.completed.contains(id));
        let outcome = match approval {
            Some(a) if a.status == ApprovalStatus::Pending => ToolOutcome::NeedsApproval {
                approval: a.id.clone(),
                status: a.status,
            },
            _ if done => ToolOutcome::Done {
                result: tool_id
                    .and_then(|id| self.results.get(id).copied().flatten())
                    .map(str::to_owned),
            },
            Some(a) if a.status == ApprovalStatus::Denied => ToolOutcome::NeedsApproval {
                approval: a.id.clone(),
                status: a.status,
            },
            _ => ToolOutcome::Running,
        };
        let name = event.tool_name.clone().unwrap_or_default();
        let mut children = Vec::new();
        if let Some(id) = tool_id.filter(|id| is_agent_tool(&name) && !ancestors.contains(id)) {
            ancestors.push(id);
            children = self
                .children
                .get(id)
                .into_iter()
                .flatten()
                .filter(|e| e.event_type == EventType::ToolCall)
                .map(|e| self.call(e, ancestors))
                .collect();
            ancestors.pop();
        }
        ToolCall {
            id: event.id.clone(),
            tool_call_id: event.tool_call_id.clone(),
            artifact: self.artifact_ref(&name, &input),
            name,
            input,
            outcome,
            denied: approval.is_some_and(|a| a.status == ApprovalStatus::Denied),
            children,
        }
    }

    /// The first task artifact the call's operations name, matched by file name (ADR-42).
    #[cfg_attr(
        not(feature = "parity"),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    fn artifact_ref(&self, name: &str, input: &Value) -> Option<ArtifactRef> {
        let mut first_op: Vec<(String, Operation)> = Vec::new();
        for (key, op) in operations(name, input) {
            if !first_op.iter().any(|(k, _)| *k == key) {
                first_op.push((key, op));
            }
        }
        first_op.into_iter().find_map(|(key, op)| {
            let artifact = self
                .artifacts
                .iter()
                .find(|a| normalize_spaces(&a.file_name) == key)?;
            Some(ArtifactRef {
                artifact: artifact.id.clone(),
                file_name: artifact.file_name.clone(),
                change: match op {
                    Operation::Write => ArtifactChange::Created,
                    Operation::Read => ArtifactChange::Read,
                    Operation::Edit | Operation::MultiEdit => ArtifactChange::Edited,
                },
            })
        })
    }
}

/// `createToolResultsByKey`, then `mapSyntheticSkillPromptsToToolResults`: a skill's prompt,
/// sent as a user message right after the call, stands in for the skill's result.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn tool_results<'a>(events: &[&'a ConversationEvent]) -> HashMap<&'a str, Option<&'a str>> {
    let mut results: HashMap<&str, Option<&str>> = events
        .iter()
        .filter(|e| e.event_type == EventType::ToolResult)
        .filter_map(|e| {
            let id = e
                .tool_result_for_id
                .as_deref()
                .filter(|id| !id.is_empty())?;
            Some((id, e.tool_result_content.as_deref()))
        })
        .collect();
    let mut skill: Option<&str> = None;
    for event in events {
        if event.event_type == EventType::ToolCall
            && normalize_tool_name(event.tool_name.as_deref().unwrap_or_default()) == "skill"
            && let Some(id) = event.tool_call_id.as_deref()
        {
            skill = Some(id);
            continue;
        }
        if event.event_type == EventType::ToolResult
            && skill.is_some()
            && event.tool_result_for_id.as_deref() == skill
        {
            continue;
        }
        if let Some(id) = skill
            && event.event_type == EventType::Message
            && event.role == Role::User
            && is_synthetic_skill_prompt(event.content.as_deref())
        {
            results.insert(id, event.content.as_deref());
        }
        skill = None;
    }
    results
}

#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn is_compaction(event: &ConversationEvent) -> bool {
    event.event_type == EventType::System
        && event
            .content
            .as_deref()
            .and_then(|c| serde_json::from_str::<Value>(c).ok())
            .is_some_and(|v| v.get("kind").and_then(Value::as_str) == Some("context_compaction"))
}

pub(crate) fn is_synthetic_skill_prompt(content: Option<&str>) -> bool {
    static CODELAYER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*<skill\s+name=").expect("valid regex"));
    content
        .is_some_and(|c| c.starts_with("Base directory for this skill:") || CODELAYER.is_match(c))
}

#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn normalize_tool_name(name: &str) -> String {
    name.chars()
        .flat_map(char::to_lowercase)
        .filter(char::is_ascii_alphanumeric)
        .collect()
}

#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn is_agent_tool(name: &str) -> bool {
    matches!(
        normalize_tool_name(name).as_str(),
        "task" | "agent" | "subagent" | "functionsagent"
    )
}

/// The web keeps `tool_input_json` as a string and parses it where it is read, so a row that
/// stores the JSON as a string reads the same as one that stores the object.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn tool_input(raw: Option<&Value>) -> Value {
    match raw {
        Some(Value::String(s)) if s.is_empty() => Value::Null,
        Some(Value::String(s)) => {
            serde_json::from_str(s).unwrap_or_else(|_| Value::String(s.clone()))
        }
        Some(value) => value.clone(),
        None => Value::Null,
    }
}

#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn live_artifacts(artifacts: &[Artifact]) -> Vec<&Artifact> {
    let mut live: Vec<&Artifact> = artifacts.iter().filter(|a| !a.is_deleted).collect();
    live.sort_by_key(|a| std::cmp::Reverse(a.last_updated_at_ms));
    live
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
enum Operation {
    Read,
    Write,
    Edit,
    MultiEdit,
}

/// `collectArtifactOperationsByKey` for one call: each artifact path it touches, keyed by file
/// name, with the operation, in the order the web pushes them.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn operations(tool_name: &str, input: &Value) -> Vec<(String, Operation)> {
    let file_path = |value: &Value| {
        value
            .get("file_path")
            .and_then(Value::as_str)
            .filter(|p| !p.is_empty())
            .and_then(artifact_key)
    };
    let name = normalize_tool_name(tool_name);
    if name == "applypatch" {
        let mut seen = HashSet::new();
        return patch_operations(input)
            .into_iter()
            .filter_map(|(path, op)| Some((artifact_key(&path)?, op)))
            .filter(|(key, _)| seen.insert(key.clone()))
            .collect();
    }
    let op = match name.as_str() {
        "read" => Operation::Read,
        "write" => Operation::Write,
        "edit" => Operation::Edit,
        "multiedit" => Operation::MultiEdit,
        _ => return Vec::new(),
    };
    let mut keys: Vec<String> = file_path(input).into_iter().collect();
    if op == Operation::MultiEdit
        && let Some(edits) = input.get("edits").and_then(Value::as_array)
    {
        keys.extend(edits.iter().filter_map(file_path));
    }
    keys.into_iter().map(|key| (key, op)).collect()
}

/// `extractApplyPatchArtifactOperations`: an added file is a write, an update, delete, or move
/// an edit, and a move replaces the path of the operation before it.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn patch_operations(input: &Value) -> Vec<(String, Operation)> {
    // `[^\n\r  ]` is JavaScript's `.`; Rust's would also take `\r`.
    static ACTION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\*\*\*\s+(Add|Update|Delete)\s+File:\s*([^\n\r  ]+)$").expect("valid regex")
    });
    static MOVE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\*\*\*\s+Move to:\s*([^\n\r  ]+)$").expect("valid regex"));
    let Some(patch) = input
        .get("patch_text")
        .filter(|v| !v.is_null())
        .or_else(|| input.get("patchText"))
        .and_then(Value::as_str)
    else {
        return Vec::new();
    };
    let mut ops: Vec<(String, Operation)> = Vec::new();
    for line in patch.split('\n') {
        if let Some(m) = ACTION.captures(line) {
            let op = if &m[1] == "Add" {
                Operation::Write
            } else {
                Operation::Edit
            };
            ops.push((js_trim(&m[2]).to_owned(), op));
        } else if let Some(m) = MOVE.captures(line) {
            let moved = (js_trim(&m[1]).to_owned(), Operation::Edit);
            match ops.last_mut() {
                Some(last) => *last = moved,
                None => ops.push(moved),
            }
        }
    }
    let mut seen = HashSet::new();
    ops.retain(|(path, _)| seen.insert(path.clone()));
    ops
}

#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// `extractArtifactPath`, then the file name the web keys operations by.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn artifact_key(file_path: &str) -> Option<String> {
    // The unescaped `.` is the web's; it matches any character before `openlayer`.
    static TASKS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"/.openlayer/tasks/([^\n\r  ]*)$").expect("valid regex"));
    static THOUGHTS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"/thoughts/([^\n\r  ]*)$").expect("valid regex"));
    let path = file_path.strip_prefix("./").unwrap_or(file_path);
    let artifact_path = if path.starts_with(".openlayer/tasks/") || path.starts_with("thoughts/") {
        path.to_owned()
    } else if let Some(m) = TASKS.captures(path) {
        format!(".openlayer/tasks/{}", &m[1])
    } else {
        format!("thoughts/{}", &THOUGHTS.captures(path)?[1])
    };
    let name = artifact_path.rsplit('/').next().filter(|n| !n.is_empty());
    Some(normalize_spaces(name.unwrap_or(&artifact_path)))
}

/// macOS puts a narrow no-break space in timestamped file names; the web folds these to spaces.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn normalize_spaces(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '\u{00a0}' | '\u{2000}'..='\u{200a}' | '\u{202f}' | '\u{205f}' | '\u{3000}' => ' ',
            c => c,
        })
        .collect()
}

#[derive(Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
struct Categories {
    new: bool,
    edited: bool,
    source: bool,
}

/// `categorizeArtifact`: new when the first operation wrote it, otherwise source when it was
/// read and edited when it was changed.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn categorize(ops: &[Operation]) -> Categories {
    let Some(&first) = ops.first() else {
        return Categories::default();
    };
    let has = |op: Operation| ops.contains(&op);
    let (read, write) = (has(Operation::Read), has(Operation::Write));
    let edit = has(Operation::Edit) || has(Operation::MultiEdit);
    if first == Operation::Write {
        return Categories {
            new: true,
            ..Categories::default()
        };
    }
    Categories {
        new: false,
        edited: edit || (write && read),
        source: first == Operation::Read || (read && !write && !edit),
    }
}

#[cfg(test)]
#[allow(
    clippy::disallowed_macros,
    reason = "test fixtures build rows and wire values as JSON"
)]
mod tests {
    use super::*;
    use crate::sessions::live::LiveBlock;

    fn message(id: &str, created_at_ms: i64) -> ConversationEvent {
        ConversationEvent {
            id: id.into(),
            session_id: "s".into(),
            event_type: EventType::Message,
            role: Role::User,
            content: Some(id.into()),
            tool_call_id: None,
            tool_name: None,
            tool_input_json: None,
            parent_tool_use_id: None,
            tool_result_for_id: None,
            tool_result_content: None,
            approval_id: None,
            user_name: None,
            created_at_ms,
        }
    }

    fn approval(id: &str, status: ApprovalStatus, created_at_ms: i64) -> Approval {
        Approval {
            id: id.into(),
            session_id: "s".into(),
            tool_use_id: Some(format!("toolu_{id}")),
            tool_name: Some("Bash".into()),
            tool_input: Some(serde_json::json!({ "command": "ls -La" })),
            status,
            created_at_ms,
        }
    }

    #[test]
    fn pending_approvals_list_even_when_no_event_links_them_oldest_first() {
        // Given a subagent's Bash call waiting for approval whose event is not saved yet, an older
        // pending approval, and one already answered, when folded, then both pending approvals
        // list oldest first and the answered one does not.
        let approvals = [
            approval("late", ApprovalStatus::Pending, 30),
            approval("answered", ApprovalStatus::Approved, 10),
            approval("early", ApprovalStatus::Pending, 20),
        ];
        let transcript = fold(
            FoldInput {
                session: None,
                events: &[message("e1", 1)],
                queued: &[],
                approvals: &approvals,
                artifacts: &[],
                live: None,
            },
            1,
        );
        let ids: Vec<&str> = transcript
            .pending_approvals
            .iter()
            .map(|a| a.id.as_str())
            .collect();
        assert_eq!(ids, ["early", "late"]);
        assert_eq!(transcript.items.len(), 1);
    }

    fn queued(id: &str, status: QueuedMessageStatus, created_at_ms: i64) -> QueuedMessage {
        QueuedMessage {
            id: id.into(),
            session_id: "s".into(),
            content: id.into(),
            status,
            author_display_name: None,
            created_at_ms,
        }
    }

    fn block(id: &str, kind: LiveBlockKind) -> LiveBlock {
        LiveBlock {
            conversation_event_id: id.into(),
            kind,
            text: format!("{id} so far"),
            finished: false,
        }
    }

    fn input<'a>(
        events: &'a [ConversationEvent],
        queued: &'a [QueuedMessage],
        live: Option<&'a LiveText>,
    ) -> FoldInput<'a> {
        FoldInput {
            session: None,
            events,
            queued,
            approvals: &[],
            artifacts: &[],
            live,
        }
    }

    #[test]
    fn delivered_queued_messages_hide_before_their_row_turns_delivered() {
        // Given a pending message whose event already synced, one still pending, and one
        // delivered (useSessionQueuedMessages.ts:9-39 filters inside live queries, so no golden)
        let events = [message("q-sent", 1)];
        let rows = [
            queued("q-late", QueuedMessageStatus::Pending, 30),
            queued("q-sent", QueuedMessageStatus::Pending, 10),
            queued("q-early", QueuedMessageStatus::Pending, 20),
            queued("q-done", QueuedMessageStatus::Delivered, 5),
        ];
        // When the transcript folds
        let transcript = fold(input(&events, &rows, None), 3);
        // Then only the undelivered pending messages remain, oldest first
        let ids: Vec<&str> = transcript.queued.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["q-early", "q-late"]);
        assert_eq!(transcript.revision, 3);
    }

    #[test]
    fn live_blocks_drop_once_their_saved_row_exists() {
        // Given a stream with a finished text block that has been saved and two still arriving
        let events = [message("saved", 1)];
        let live = LiveText {
            blocks: vec![
                block("saved", LiveBlockKind::Text),
                block("thinking", LiveBlockKind::Thinking),
                block("typing", LiveBlockKind::Text),
            ],
            received_at: None,
        };
        // When the transcript folds
        let transcript = fold(input(&events, &[], Some(&live)), 1);
        // Then the saved row shows once, followed by the in-progress blocks in stream order
        assert_eq!(
            transcript.items,
            [
                TranscriptItem::User {
                    id: "saved".into(),
                    text: "saved".into(),
                    author: None,
                },
                TranscriptItem::Thinking {
                    id: "thinking".into(),
                    text: "thinking so far".into(),
                    live: true,
                },
                TranscriptItem::Assistant {
                    id: "typing".into(),
                    text: "typing so far".into(),
                    live: true,
                },
            ]
        );
    }

    #[test]
    fn a_subagent_that_names_itself_as_parent_does_not_recurse_forever() {
        // Given an Agent call whose own row claims to be its child
        let mut call = message("loop", 1);
        call.event_type = EventType::ToolCall;
        call.tool_name = Some("Agent".into());
        call.tool_call_id = Some("tc".into());
        let mut child = call.clone();
        child.id = "child".into();
        child.parent_tool_use_id = Some("tc".into());
        let events = [call, child];
        // When the transcript folds
        let transcript = fold(input(&events, &[], None), 1);
        // Then the call shows its child once and stops there
        let [TranscriptItem::Tool(root)] = transcript.items.as_slice() else {
            panic!("expected one tool call, got {:?}", transcript.items);
        };
        assert_eq!(root.children.len(), 1);
        assert!(root.children[0].children.is_empty());
    }

    #[test]
    fn a_denied_call_stays_denied_after_its_result_arrives() {
        // Given a Bash call whose approval was denied and whose error result then synced
        let mut call = message("call", 1);
        call.event_type = EventType::ToolCall;
        call.tool_name = Some("Bash".into());
        call.tool_call_id = Some("toolu_no".into());
        let mut result = message("result", 2);
        result.event_type = EventType::ToolResult;
        result.tool_result_for_id = Some("toolu_no".into());
        result.tool_result_content = Some("The user denied this tool call".into());
        let events = [call, result];
        let approvals = [approval("no", ApprovalStatus::Denied, 1)];
        // When the transcript folds
        let transcript = fold(
            FoldInput {
                approvals: &approvals,
                ..input(&events, &[], None)
            },
            1,
        );
        // Then the outcome is done, as the web folds it, and the call still says it was denied
        let [TranscriptItem::Tool(folded)] = transcript.items.as_slice() else {
            panic!("expected one tool call, got {:?}", transcript.items);
        };
        assert!(matches!(folded.outcome, ToolOutcome::Done { .. }));
        assert!(folded.denied);
    }
}
