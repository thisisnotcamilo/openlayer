//! Rows go through `Store::apply` as deltas, the path the followers use, so view tests check the
//! real store and fold.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use serde_json::{Map, Value};
use uuid::Uuid;

use crate::api::{ContinueIntent, ContinueOutcome, LaunchRequest};
use crate::artifacts::{BodyState, parse_body};
use crate::auth::{AuthInput, DeviceCode, SavedSession};
use crate::client::{Client, CmdKind, Focus, Input, InputKind, SubId, Want};
use crate::commands::{Reported, ReportedCommands};
use crate::document::Document;
use crate::domain::{
    Approval, ApprovalId, ApprovalStatus, Artifact, ArtifactBody, ArtifactId, ArtifactKind,
    Comment, CommentId, CommentKind, ConversationEvent, Decision, EventType, Host, HostId, Member,
    PermissionsMode, QueuedMessage, QueuedMessageId, Role, Session, SessionHost, SessionId,
    SessionStatus, Task, TaskId, TxId,
};
use crate::env::Environment;
use crate::error::{ApiError, FetchFault, SyncFault};
use crate::sessions::SessionPatch;
use crate::sessions::fork::ForkDraft;
use crate::sessions::launch::StoredDefaults;
use crate::sessions::live::{LiveBlockKind, LiveStatus};
use crate::sync::{Delta, DeltaKind, Route, Rows, SyncState};
use crate::writes::{Delivery, Posted, Request, WriteId};

pub const USER: &str = "fixture-user";

const EPOCH_MS: i64 = 1_796_833_496_000;

pub struct ClientFixture {
    focus: Focus,
    tasks: Vec<Task>,
    sessions: Vec<Session>,
    events: Vec<ConversationEvent>,
    approvals: Vec<Approval>,
    queued: Vec<QueuedMessage>,
    hosts: Vec<SessionHost>,
    own_hosts: Vec<Host>,
    artifacts: Vec<Artifact>,
    comments: Vec<Comment>,
    members: Vec<Member>,
    host_aliases: HashMap<String, String>,
    slash_commands: Vec<ReportedCommands>,
    next: u64,
}

pub fn environment() -> Environment {
    Environment::fixture()
}

impl ClientFixture {
    pub fn signed_in(focus: Focus) -> Self {
        Self {
            focus,
            tasks: Vec::new(),
            sessions: Vec::new(),
            events: Vec::new(),
            approvals: Vec::new(),
            queued: Vec::new(),
            hosts: Vec::new(),
            own_hosts: Vec::new(),
            artifacts: Vec::new(),
            comments: Vec::new(),
            members: Vec::new(),
            host_aliases: HashMap::new(),
            slash_commands: Vec::new(),
            next: 0,
        }
    }

    pub fn member(&mut self, id: &str, name: &str) {
        self.members.push(Member {
            id: id.to_owned(),
            name: name.to_owned(),
        });
    }

    /// What the host of `session` reported for Claude Code: for the session's working
    /// directory when `workspace`, else for the host as a whole. Each entry is a name and a
    /// description.
    pub fn reported_commands(
        &mut self,
        session: &SessionId,
        workspace: bool,
        commands: &[(&str, &str)],
    ) {
        let Some(row) = self.sessions.iter().find(|row| &row.id == session) else {
            return;
        };
        let host_id = row.host_id.clone().unwrap_or_default();
        let workspace_path = if workspace {
            row.working_directory.clone().unwrap_or_default()
        } else {
            String::new()
        };
        self.slash_commands.push(ReportedCommands {
            key: format!("{USER}/{host_id}/claude/{workspace_path}"),
            host_id,
            agent: "claude".to_owned(),
            workspace_path,
            commands: commands
                .iter()
                .map(|(name, description)| Reported {
                    name: (*name).to_owned(),
                    description: Some((*description).to_owned()),
                    scope: Some("project".to_owned()),
                })
                .collect(),
            skills: Vec::new(),
        });
    }

    pub fn host_alias(&mut self, session: &SessionId, nickname: &str) {
        if let Some(host) = self
            .sessions
            .iter()
            .find(|row| &row.id == session)
            .and_then(|row| row.host_id.clone())
        {
            self.host_aliases.insert(host, nickname.to_owned());
        }
    }

    /// What the built client looks at. A session's focus names ids this fixture mints, so it
    /// is usually stated after the rows.
    pub fn focus(&mut self, focus: Focus) {
        self.focus = focus;
    }

    pub fn task(&mut self, name: &str, slug: &str) -> TaskId {
        let (id, at) = self.mint();
        let id = TaskId::from(id);
        self.tasks.push(Task {
            id: id.clone(),
            name: name.to_owned(),
            slug: Some(slug.to_owned()),
            archived: false,
            is_draft: false,
            resource_owner_user_id: USER.to_owned(),
            created_at_ms: at,
            updated_at_ms: at,
            default_working_directory: None,
            ticket_id: None,
            ticket_description: None,
            ticket_provider: None,
            workflow_type: None,
            worktree_timing: None,
            workspace_id: None,
            auto_advance: crate::domain::AutoAdvanceFlags::default(),
        });
        id
    }

    /// A session of `task` with this status and `events` user and assistant messages.
    pub fn session(&mut self, task: &TaskId, status: SessionStatus, events: usize) -> SessionId {
        let (id, at) = self.mint();
        let id = SessionId::from(id);
        self.sessions.push(Session {
            id: id.clone(),
            task_id: Some(task.clone()),
            coding_agent: "claude-code".to_owned(),
            host_id: None,
            title: Some(format!("Session {}", self.sessions.len() + 1)),
            summary: None,
            prompt: None,
            status,
            permissions_mode: PermissionsMode::Default,
            error_message: None,
            error_reason: None,
            created_at_ms: at,
            last_activity_at_ms: Some(at),
            working_directory: None,
            labels: Vec::new(),
            archived: false,
            created_by: USER.to_owned(),
            resource_owner_user_id: USER.to_owned(),
            model: None,
            resolved_model: None,
            provider: None,
            effort: None,
            fast_mode: false,
            context_window_tokens: None,
            context_window_limit: None,
            multiplayer_prompting: crate::domain::MultiplayerPrompting::default(),
        });
        for n in 0..events {
            let role = if n % 2 == 0 {
                Role::User
            } else {
                Role::Assistant
            };
            let event = self.event(&id, EventType::Message, role);
            self.events.push(ConversationEvent {
                content: Some(format!("Message {}", n + 1)),
                ..event
            });
        }
        id
    }

    pub fn edit_task(&mut self, task: &TaskId, edit: impl FnOnce(&mut Task)) {
        if let Some(row) = self.tasks.iter_mut().find(|row| &row.id == task) {
            edit(row);
        }
    }

    pub fn edit_session(&mut self, session: &SessionId, edit: impl FnOnce(&mut Session)) {
        if let Some(row) = self.sessions.iter_mut().find(|row| &row.id == session) {
            edit(row);
        }
    }

    pub fn host(&mut self, session: &SessionId, name: &str, online: bool, last_seen_ms: i64) {
        let (id, _) = self.mint();
        let host_id = id.hyphenated().to_string();
        self.edit_session(session, |row| row.host_id = Some(host_id.clone()));
        self.hosts.push(SessionHost {
            key: format!("{host_id}/{USER}"),
            host_id,
            user_id: USER.to_owned(),
            host_name: Some(name.to_owned()),
            online,
            last_seen_ms,
            installing_update: false,
        });
    }

    /// A host of the user's own that launches sessions.
    pub fn own_host(&mut self, name: &str, online: bool) -> HostId {
        let (id, at) = self.mint();
        let host_id = id.hyphenated().to_string();
        self.own_hosts.push(Host {
            key: format!("{host_id}/{USER}"),
            host_id: host_id.clone(),
            host_name: Some(name.to_owned()),
            online,
            daemon_version: Some("1.0.0".to_owned()),
            last_seen_ms: at,
            installing_update: false,
            desktop: false,
            attached_sessions_only: false,
            supported_models: None,
        });
        host_id
    }

    pub fn edit_own_host(&mut self, host: &str, edit: impl FnOnce(&mut Host)) {
        if let Some(row) = self.own_hosts.iter_mut().find(|row| row.host_id == host) {
            edit(row);
        }
    }

    /// A pending approval for a Bash call with this command in `session`: the call's event
    /// and its approval row, joined by the tool use id as the daemon saves them.
    pub fn pending_bash_approval(&mut self, session: &SessionId, command: &str) -> ApprovalId {
        let input = Value::Object(Map::from_iter([(
            "command".to_owned(),
            Value::String(command.to_owned()),
        )]));
        let event = self.event(session, EventType::ToolCall, Role::Assistant);
        let tool_use_id = format!("toolu_{}", event.id);
        let (approval, at) = self.mint();
        let approval = ApprovalId::from(approval);
        self.approvals.push(Approval {
            id: approval.clone(),
            session_id: session.clone(),
            tool_use_id: Some(tool_use_id.clone()),
            tool_name: Some("Bash".to_owned()),
            tool_input: Some(input.clone()),
            status: ApprovalStatus::Pending,
            created_at_ms: at,
        });
        self.events.push(ConversationEvent {
            tool_call_id: Some(tool_use_id),
            tool_name: Some("Bash".to_owned()),
            tool_input_json: Some(input),
            ..event
        });
        approval
    }

    /// A subagent the agent started in `session`, with one call of its own; `finished` adds
    /// its result, as the daemon saves it when the subagent returns.
    pub fn subagent(&mut self, session: &SessionId, description: &str, finished: bool) {
        let input = Value::Object(Map::from_iter([
            (
                "description".to_owned(),
                Value::String(description.to_owned()),
            ),
            (
                "subagent_type".to_owned(),
                Value::String("Explore".to_owned()),
            ),
        ]));
        let call = self.event(session, EventType::ToolCall, Role::Assistant);
        let tool_use_id = format!("toolu_{}", call.id);
        self.events.push(ConversationEvent {
            tool_call_id: Some(tool_use_id.clone()),
            tool_name: Some("Agent".to_owned()),
            tool_input_json: Some(input),
            ..call
        });
        let child = self.event(session, EventType::ToolCall, Role::Assistant);
        let child_id = format!("toolu_{}", child.id);
        self.events.push(ConversationEvent {
            tool_call_id: Some(child_id),
            tool_name: Some("Grep".to_owned()),
            tool_input_json: Some(Value::Object(Map::new())),
            parent_tool_use_id: Some(tool_use_id.clone()),
            ..child
        });
        if finished {
            let result = self.event(session, EventType::ToolResult, Role::User);
            self.events.push(ConversationEvent {
                tool_result_for_id: Some(tool_use_id),
                tool_result_content: Some("Done".to_owned()),
                ..result
            });
        }
    }

    pub fn user_message(&mut self, session: &SessionId, text: &str) {
        self.message(session, Role::User, text);
    }

    pub fn agent_message(&mut self, session: &SessionId, text: &str) {
        self.message(session, Role::Assistant, text);
    }

    /// A compaction of `session`'s context: the turns up to this one fold into one row.
    pub fn compaction(&mut self, session: &SessionId) {
        let event = self.event(session, EventType::System, Role::System);
        self.events.push(ConversationEvent {
            content: Some(r#"{"kind":"context_compaction"}"#.to_owned()),
            ..event
        });
    }

    fn message(&mut self, session: &SessionId, role: Role, text: &str) {
        let event = self.event(session, EventType::Message, role);
        self.events.push(ConversationEvent {
            content: Some(text.to_owned()),
            ..event
        });
    }

    /// A Bash call in `session` with no result yet: still running, or cut off by an interrupt.
    pub fn unfinished_bash_call(&mut self, session: &SessionId, command: &str) {
        let event = self.event(session, EventType::ToolCall, Role::Assistant);
        self.events.push(ConversationEvent {
            tool_call_id: Some(format!("toolu_{}", event.id)),
            tool_name: Some("Bash".to_owned()),
            tool_input_json: Some(Value::Object(Map::from_iter([(
                "command".to_owned(),
                Value::String(command.to_owned()),
            )]))),
            ..event
        });
    }

    pub fn bash_call(&mut self, session: &SessionId, command: &str, result: &str) {
        self.unfinished_bash_call(session, command);
        let call = self
            .events
            .last()
            .and_then(|event| event.tool_call_id.clone());
        let event = self.event(session, EventType::ToolResult, Role::User);
        self.events.push(ConversationEvent {
            tool_result_for_id: call,
            tool_result_content: Some(result.to_owned()),
            ..event
        });
    }

    /// With no result yet.
    pub fn write_call(&mut self, session: &SessionId, file_path: &str) {
        let event = self.event(session, EventType::ToolCall, Role::Assistant);
        self.events.push(ConversationEvent {
            tool_call_id: Some(format!("toolu_{}", event.id)),
            tool_name: Some("Write".to_owned()),
            tool_input_json: Some(Value::Object(Map::from_iter([(
                "file_path".to_owned(),
                Value::String(file_path.to_owned()),
            )]))),
            ..event
        });
    }

    pub fn queued_message(&mut self, session: &SessionId, text: &str) {
        let (id, at) = self.mint();
        self.queued.push(QueuedMessage {
            id: id.into(),
            session_id: session.clone(),
            content: text.to_owned(),
            status: crate::domain::QueuedMessageStatus::Pending,
            author_display_name: None,
            created_at_ms: at,
        });
    }

    /// An artifact of `task` stored inline, owned by the fixture user; its kind follows the
    /// file name's extension, for fewer extensions than the row decoder knows.
    pub fn artifact(&mut self, task: &TaskId, file_name: &str, content: &str) -> ArtifactId {
        let (id, at) = self.mint();
        let id = ArtifactId::from(id);
        let extension = file_name.rsplit_once('.').map_or("", |(_, e)| e);
        self.artifacts.push(Artifact {
            id: id.clone(),
            task_id: Some(task.clone()),
            file_name: file_name.to_owned(),
            kind: match extension {
                "md" => ArtifactKind::Markdown,
                "html" => ArtifactKind::Html,
                "png" | "svg" => ArtifactKind::Image,
                _ => ArtifactKind::Other,
            },
            body: ArtifactBody::Inline(content.to_owned()),
            content_hash: format!("hash-{}", self.next),
            last_updated_at_ms: at,
            is_deleted: false,
            resource_owner_user_id: USER.to_owned(),
        });
        id
    }

    /// Makes the body of `artifact` one whose load fails.
    pub fn lose_body(&mut self, artifact: &ArtifactId) {
        if let Some(row) = self.artifacts.iter_mut().find(|row| &row.id == artifact) {
            row.body = ArtifactBody::Remote;
        }
    }

    pub fn edit_artifact(&mut self, artifact: &ArtifactId, content: &str) {
        let (_, at) = self.mint();
        let next = self.next;
        if let Some(row) = self.artifacts.iter_mut().find(|a| &a.id == artifact) {
            row.body = ArtifactBody::Inline(content.to_owned());
            row.content_hash = format!("hash-{next}");
            row.last_updated_at_ms = at;
        }
    }

    pub fn comment(&mut self, artifact: &ArtifactId, block: usize, text: &str) -> CommentId {
        let (id, at) = self.mint();
        let id = CommentId::from(id);
        let anchor = self
            .artifacts
            .iter()
            .find(|a| &a.id == artifact)
            .and_then(|a| match &a.body {
                ArtifactBody::Inline(content) => Document::parse(content).anchor_block(block),
                ArtifactBody::Remote => None,
            });
        self.comments.push(Comment {
            id: id.clone(),
            artifact_id: artifact.clone(),
            parent_id: None,
            kind: CommentKind::Comment,
            content_text: text.to_owned(),
            author_key: USER.to_owned(),
            author_display_name: None,
            anchor,
            resolved: false,
            is_deleted: false,
            created_at_ms: at,
        });
        id
    }

    pub fn reply_to(&mut self, root: &CommentId, text: &str) {
        let (id, at) = self.mint();
        if let Some(root) = self.comments.iter().find(|c| &c.id == root).cloned() {
            self.comments.push(Comment {
                id: CommentId::from(id),
                parent_id: Some(root.id),
                content_text: text.to_owned(),
                anchor: None,
                created_at_ms: at,
                ..root
            });
        }
    }

    pub fn resolve_comment(&mut self, comment: &CommentId) {
        if let Some(row) = self.comments.iter_mut().find(|c| &c.id == comment) {
            row.resolved = true;
        }
    }

    pub fn build(&self, environment: Environment) -> Client {
        let mut client = self.build_loading(environment);
        let now = Instant::now();
        // Each synced shape may release more wants (the live reader, Home's shapes).
        let mut synced = HashSet::new();
        loop {
            let inputs = self.inputs_where(&client, |sub| !synced.contains(&sub));
            if inputs.is_empty() {
                break;
            }
            synced.extend(client.running.values().copied());
            for input in inputs {
                client.apply(input, now);
            }
        }
        client.drain_cmds().for_each(drop);
        client
    }

    /// A signed-in client, told who its user is, whose readers started but delivered nothing:
    /// every view is still loading.
    pub fn build_loading(&self, environment: Environment) -> Client {
        let saved = SavedSession {
            session: "fixture-session".into(),
            expires_at_ms: None,
            idle_expires_at_ms: None,
        };
        let mut client = Client::new(environment, Ok(Some(saved)), self.focus.clone());
        if let Some(epoch) = client.auth.current.as_ref().map(|c| c.epoch) {
            let user = Ok(crate::client::Me::fixture(USER));
            client.apply(Input(InputKind::Me { epoch, user }), Instant::now());
            // A fixture with no members stands for a list that has not loaded.
            if !self.members.is_empty() {
                let members = self.members.clone();
                client.apply(Input(InputKind::Members { epoch, members }), Instant::now());
            }
            let defaults = StoredDefaults::default();
            client.apply(
                Input(InputKind::LaunchDefaults { epoch, defaults }),
                Instant::now(),
            );
            let aliases = self.host_aliases.clone();
            client.apply(
                Input(InputKind::HostAliases { epoch, aliases }),
                Instant::now(),
            );
        }
        client.drain_cmds().for_each(drop);
        client
    }

    /// Every fixture row again, as up-to-date deltas for each shape `client` runs now, each
    /// followed by its live state. For rows added after `build`, or a focus that changed.
    pub fn inputs(&self, client: &Client) -> Vec<Input> {
        self.inputs_where(client, |_| true)
    }

    fn inputs_where(&self, client: &Client, deliver: impl Fn(SubId) -> bool) -> Vec<Input> {
        let mut inputs = Vec::new();
        for (want, &sub) in &client.running {
            if !deliver(sub) {
                continue;
            }
            let route = match want {
                Want::Shape(route) => route,
                Want::Live(_) => {
                    let status = LiveStatus::Live;
                    inputs.push(Input(InputKind::LiveState { sub, status }));
                    continue;
                }
                Want::Body(key) => {
                    let state = self
                        .artifacts
                        .iter()
                        .find(|a| a.id == key.artifact && a.content_hash == key.content_hash)
                        .and_then(|a| match &a.body {
                            ArtifactBody::Inline(text) => Some((a.kind, text.clone())),
                            ArtifactBody::Remote => None,
                        })
                        .map_or(
                            BodyState::Failed(FetchFault::Unreachable),
                            |(kind, text)| {
                                parse_body(kind, text.into_bytes())
                                    .map_or_else(BodyState::Failed, BodyState::Ready)
                            },
                        );
                    inputs.push(Input(InputKind::Body { sub, state }));
                    continue;
                }
            };
            let delta = Delta {
                kind: DeltaKind::UpToDate,
                upserts: self.rows(route),
                removed: Vec::new(),
                txids: Vec::new(),
                bounds: None,
                rejected: Vec::new(),
                received_at: Instant::now(),
            };
            inputs.push(Input(InputKind::Shape { sub, delta }));
            let state = SyncState::Live;
            inputs.push(Input(InputKind::ShapeState { sub, state }));
        }
        inputs
    }

    fn rows(&self, route: &Route) -> Rows {
        fn of<R: Clone>(rows: &[R], keep: impl Fn(&R) -> bool) -> Vec<R> {
            rows.iter().filter(|row| keep(row)).cloned().collect()
        }
        match route {
            Route::Tasks => Rows::Tasks(self.tasks.clone()),
            Route::Sessions => Rows::Sessions(self.sessions.clone()),
            Route::SessionHosts => Rows::SessionHosts(self.hosts.clone()),
            Route::OwnHosts => Rows::OwnHosts(self.own_hosts.clone()),
            Route::AgentSlashCommands => Rows::SlashCommands(self.slash_commands.clone()),
            Route::TaskSessions(task) => {
                Rows::Sessions(of(&self.sessions, |s| s.task_id.as_ref() == Some(task)))
            }
            Route::SessionEvents(session) => {
                Rows::Events(of(&self.events, |e| &e.session_id == session))
            }
            Route::SessionQueued(session) => {
                Rows::Queued(of(&self.queued, |q| &q.session_id == session))
            }
            Route::SessionApprovals(session) => {
                Rows::Approvals(of(&self.approvals, |a| &a.session_id == session))
            }
            Route::TaskArtifacts(task) => {
                Rows::Artifacts(of(&self.artifacts, |a| a.task_id.as_ref() == Some(task)))
            }
            Route::TaskArtifactComments(task) => Rows::Comments(of(&self.comments, |c| {
                self.artifacts
                    .iter()
                    .any(|a| a.id == c.artifact_id && a.task_id.as_ref() == Some(task))
            })),
        }
    }

    fn event(
        &mut self,
        session: &SessionId,
        event_type: EventType,
        role: Role,
    ) -> ConversationEvent {
        let (id, at) = self.mint();
        ConversationEvent {
            id: id.hyphenated().to_string(),
            session_id: session.clone(),
            event_type,
            role,
            content: None,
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

    fn mint(&mut self) -> (Uuid, i64) {
        self.next += 1;
        let at = EPOCH_MS + i64::try_from(self.next).unwrap_or(i64::MAX / 2) * 1_000;
        (
            Uuid::from_u128(0x01a2_7114_cad0_7903_89d0_0000_0000_0000 | u128::from(self.next)),
            at,
        )
    }
}

/// What the client asked the driver to do, as a test reads it. Reader starts and stops and
/// the credential hand-off are left out: they follow from the focus and the auth state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Call {
    Send {
        write: WriteId,
        session: SessionId,
        message_id: String,
        text: String,
        delivery: Delivery,
    },
    Answer {
        write: WriteId,
        approval: ApprovalId,
        decision: Decision,
        comment: Option<String>,
    },
    Interrupt {
        write: WriteId,
        session: SessionId,
    },
    LaunchTask {
        write: WriteId,
        task: TaskId,
        session: SessionId,
        name: String,
        message: String,
        host: HostId,
        directory: String,
        model: String,
        permissions_mode: PermissionsMode,
    },
    LaunchSession {
        write: WriteId,
        task: TaskId,
        session: SessionId,
        prompt: String,
        host: HostId,
        directory: String,
    },
    Fork {
        write: WriteId,
        session: SessionId,
        source: SessionId,
        draft: ForkDraft,
    },
    RemoveQueued {
        write: WriteId,
        queued: QueuedMessageId,
    },
    SendQueuedNow {
        write: WriteId,
        queued: QueuedMessageId,
    },
    EditQueued {
        write: WriteId,
        queued: QueuedMessageId,
        text: String,
    },
    UpdateSession {
        write: WriteId,
        session: SessionId,
        patch: SessionPatch,
    },
    Comment {
        write: WriteId,
        id: CommentId,
        artifact: ArtifactId,
        text: String,
    },
    ResolveComments {
        write: WriteId,
        artifact: ArtifactId,
        roots: Vec<CommentId>,
    },
    /// `agentCommands.discoverWorkspace`, which has no reply to answer.
    DiscoverCommands {
        host: String,
        workspace: String,
    },
    BeginSignIn,
    CancelSignIn,
    EndSession,
}

pub fn calls(client: &mut Client) -> Vec<Call> {
    client
        .drain_cmds()
        .filter_map(|cmd| match cmd.0 {
            CmdKind::Post(post) => Some(match post.request {
                Request::Continue(request) => Call::Send {
                    write: post.write,
                    session: request.session,
                    message_id: request.message_id.hyphenated().to_string(),
                    text: request.text,
                    delivery: match request.intent {
                        ContinueIntent::Send => Delivery::Send,
                        ContinueIntent::Queue => Delivery::Queue,
                        ContinueIntent::InterruptAndSend => Delivery::InterruptAndSend,
                    },
                },
                Request::Resolve(request) => Call::Answer {
                    write: post.write,
                    approval: request.approval,
                    decision: request.decision,
                    comment: request.comment,
                },
                Request::Launch(request) => match *request {
                    LaunchRequest::Task(request) => Call::LaunchTask {
                        write: post.write,
                        task: request.task,
                        session: request.run.session.into(),
                        name: request.name,
                        message: request.first.message,
                        host: request.run.host,
                        directory: request.run.directory,
                        model: request.run.model,
                        permissions_mode: request.run.permissions_mode,
                    },
                    LaunchRequest::Session(request) => Call::LaunchSession {
                        write: post.write,
                        task: request.task,
                        session: request.run.session.into(),
                        prompt: request.prompt,
                        host: request.run.host,
                        directory: request.run.directory,
                    },
                },
                Request::Fork(request) => Call::Fork {
                    write: post.write,
                    session: request.session.into(),
                    source: request.source,
                    draft: request.draft,
                },
                Request::Interrupt(session) => Call::Interrupt {
                    write: post.write,
                    session,
                },
                Request::RemoveQueued { queued, .. } => Call::RemoveQueued {
                    write: post.write,
                    queued,
                },
                Request::SendQueuedNow { queued, .. } => Call::SendQueuedNow {
                    write: post.write,
                    queued,
                },
                Request::EditQueued { queued, text, .. } => Call::EditQueued {
                    write: post.write,
                    queued,
                    text,
                },
                Request::UpdateSession { session, patch } => Call::UpdateSession {
                    write: post.write,
                    session,
                    patch,
                },
                Request::CreateComment(request) => Call::Comment {
                    write: post.write,
                    id: request.id,
                    artifact: request.artifact,
                    text: request.text,
                },
                Request::ResolveComments(request) => Call::ResolveComments {
                    write: post.write,
                    artifact: request.artifact,
                    roots: request.roots,
                },
            }),
            CmdKind::Auth(crate::auth::AuthEffect::BeginDeviceLogin) => Some(Call::BeginSignIn),
            CmdKind::Auth(crate::auth::AuthEffect::CancelDeviceLogin) => Some(Call::CancelSignIn),
            CmdKind::Auth(crate::auth::AuthEffect::EndSession(_)) => Some(Call::EndSession),
            CmdKind::Auth(_)
            | CmdKind::Start { .. }
            | CmdKind::Load { .. }
            | CmdKind::Stop { .. }
            | CmdKind::FetchMe { .. }
            | CmdKind::FetchMembers { .. }
            | CmdKind::FetchHostAliases { .. }
            | CmdKind::FetchLaunchDefaults { .. } => None,
            CmdKind::DiscoverCommands { host, workspace } => {
                Some(Call::DiscoverCommands { host, workspace })
            }
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply {
    Accepted(u64),
    Unreachable,
}

pub fn reply(call: &Call, reply: Reply) -> Option<Input> {
    let write = match call {
        Call::Send { write, .. }
        | Call::Answer { write, .. }
        | Call::Interrupt { write, .. }
        | Call::Fork { write, .. }
        | Call::LaunchTask { write, .. }
        | Call::LaunchSession { write, .. }
        | Call::RemoveQueued { write, .. }
        | Call::SendQueuedNow { write, .. }
        | Call::EditQueued { write, .. }
        | Call::UpdateSession { write, .. }
        | Call::Comment { write, .. }
        | Call::ResolveComments { write, .. } => *write,
        Call::BeginSignIn
        | Call::CancelSignIn
        | Call::EndSession
        | Call::DiscoverCommands { .. } => return None,
    };
    let result = match (reply, call) {
        (Reply::Accepted(txid), Call::Send { .. }) => {
            Ok(Posted::Continue(ContinueOutcome::Queued(TxId(txid))))
        }
        (Reply::Accepted(txid), Call::LaunchTask { session, .. }) => Ok(Posted::Launched {
            session: session.clone(),
            txid: TxId(txid),
        }),
        (Reply::Accepted(txid), _) => Ok(Posted::Txid(TxId(txid))),
        (Reply::Unreachable, _) => Err(ApiError::Unreachable),
    };
    Some(Input(InputKind::Posted { write, result }))
}

/// The server answers that the draft of a posted launch already runs as `session`.
pub fn launched_as(call: &Call, session: &SessionId) -> Option<Input> {
    let Some(Input(InputKind::Posted { write, .. })) = reply(call, Reply::Unreachable) else {
        return None;
    };
    let result = Ok(Posted::Launched {
        session: session.clone(),
        txid: TxId(1),
    });
    Some(Input(InputKind::Posted { write, result }))
}

/// The server refuses a posted call with a 403: nothing committed. `None` for a call that is
/// not a post.
pub fn refuse(call: &Call) -> Option<Input> {
    let Some(Input(InputKind::Posted { write, .. })) = reply(call, Reply::Unreachable) else {
        return None;
    };
    let result = Err(ApiError::Refused {
        status: 403,
        code: crate::error::ErrorCode::Forbidden,
        message: "Forbidden".to_owned(),
    });
    Some(Input(InputKind::Posted { write, result }))
}

pub fn retrying(client: &Client, attempt: u32, since: Instant, fault: &SyncFault) -> Vec<Input> {
    client
        .running
        .iter()
        .filter(|(want, _)| matches!(want, Want::Shape(_)))
        .map(|(_, &sub)| {
            let state = SyncState::Retrying {
                attempt,
                since,
                fault: fault.clone(),
            };
            Input(InputKind::ShapeState { sub, state })
        })
        .collect()
}

/// The live reader of `session` streams `text` as one unfinished block, the `n`th of its
/// turn, as the daemon appends a delta before the saved row exists. `None` when `client` does
/// not read that session's stream.
#[expect(
    clippy::disallowed_macros,
    reason = "a stream row written as the daemon's JSON"
)]
pub fn live_block(
    client: &Client,
    session: &SessionId,
    n: u32,
    kind: LiveBlockKind,
    text: &str,
) -> Option<Input> {
    let sub = *client.running.get(&Want::Live(session.clone()))?;
    let kind = match kind {
        LiveBlockKind::Text => "text_delta",
        LiveBlockKind::Thinking => "thinking_delta",
    };
    let block = format!("live-block-{n}");
    let value = serde_json::json!({
        "type": kind,
        "key": format!("{block}-delta-0"),
        "headers": {"operation": "insert"},
        "value": {"conversation_event_id": block, "message_seq": 0, "timestamp": n,
            "block_seq": n, "delta_seq": 0, "content": text},
    });
    let values = vec![serde_json::from_value(value).ok()?];
    Some(Input(InputKind::Live {
        sub,
        values,
        received_at: Instant::now(),
    }))
}

pub fn device_code(user_code: &str) -> Input {
    Input(InputKind::Auth(AuthInput::DeviceCode(DeviceCode {
        user_code: user_code.to_owned(),
        verification_uri: "https://fixture.localhost/device".to_owned(),
        expires_at: std::time::SystemTime::UNIX_EPOCH,
    })))
}

pub fn focus(client: &Client) -> &Focus {
    &client.focus
}
