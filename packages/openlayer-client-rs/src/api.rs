//! Writes and one-off reads through the API.
//!
//! The request and response types are generated from the oRPC contract by progenitor
//! (ADR-06); this facade is the only surface the rest of the client sees, so the
//! generated module can be regenerated without touching callers.

#[allow(clippy::all, unused, mismatched_lifetime_syntaxes)]
mod generated;

use generated::{ClientInfo, types};
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderValue};
use url::Url;
use uuid::Uuid;

use crate::document::AnchorV2;
use crate::domain::{
    ApprovalId, ArtifactId, CommentId, CommentKind, EventId, HostId, PermissionsMode,
    QueuedMessageId, SessionId, TaskId, TxId,
};
use crate::environment::{Credential, Environment};
use crate::sessions::launch::{Workflow, auto_advance_flags};
use crate::{Error, Result};

#[derive(Debug, Clone)]
pub struct NewComment {
    pub artifact_id: ArtifactId,
    pub kind: CommentKind,
    pub content_text: String,
    pub anchor: AnchorV2,
    pub parent_id: Option<CommentId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryIntent {
    /// Continue the session now.
    Send,
    /// Queue behind the running turn.
    Queue,
}

/// `sessions.v2.continue` intents. `Send` on a working session only queues (S8 section 3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContinueIntent {
    Send,
    Queue,
    InterruptAndSend,
}

/// Which shape confirms the write depends on the result, so the caller must keep it apart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContinueOutcome {
    /// Confirmed on the session's queued-messages shape.
    Queued(TxId),
    /// Confirmed on the session's events shape (the user event lands in the same transaction).
    Continued(TxId),
    Rejected(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecision {
    Approve,
    Deny,
}

/// What `tasks.launchDraft` needs for a directory task (S11 section 2). Ids are client UUIDv7s.
#[derive(Debug, Clone)]
pub struct LaunchDraft {
    pub task_id: TaskId,
    pub session_id: SessionId,
    pub event_id: EventId,
    pub title: String,
    pub slug: String,
    /// The user's prompt, written to `task.md`.
    pub task_prompt: String,
    /// What the first session receives; for `prd_tdd` the fixed skill prompt (ADR-39).
    pub first_message: String,
    pub workflow: Workflow,
    pub permissions_mode: Option<String>,
    pub host_id: HostId,
    pub working_directory: String,
    pub coding_agent: String,
    pub model: Option<String>,
}

/// What `sessions.launch` needs for a new session on a directory task.
#[derive(Debug, Clone)]
pub struct LaunchSession {
    pub task_id: TaskId,
    pub session_id: SessionId,
    pub event_id: EventId,
    pub prompt: String,
    pub host_id: HostId,
    pub working_directory: String,
    pub coding_agent: String,
    pub model: Option<String>,
}

/// `sessions.fork`: a new session that branches just before `fork_at_event`, a user
/// message of `source`, with `text` in its place.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForkSession {
    pub session_id: SessionId,
    pub event_id: EventId,
    pub source: SessionId,
    pub fork_at_event: EventId,
    pub text: String,
    pub archive_source: bool,
}

/// The launch defaults the server stores (`auth.user.settings.get`); the rest live in the browser.
#[derive(Debug, Clone, Default)]
pub struct UserLaunchSettings {
    pub coding_agent: Option<String>,
    pub model: Option<String>,
}

/// One member of the user's organization, for the owner filter and owner names (ADR-54).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    pub id: String,
    pub email: String,
    /// First and last name, else the email, as the web's board shows a member.
    pub display_name: String,
}

/// `useStreamDB`'s hydration retry: up to ten retries, 150 ms doubling each time, capped at 500 ms.
const HYDRATION_MAX_RETRIES: u32 = 10;

fn hydration_delay(retries: u32) -> std::time::Duration {
    std::time::Duration::from_millis((150_u64 << retries.min(8)).min(500))
}

/// `tasks.list` caps a page at 100 rows.
const TASK_PAGE_SIZE: std::num::NonZeroU64 = std::num::NonZeroU64::new(100).unwrap();

#[derive(Clone)]
pub struct ApiClient {
    environment: Environment,
    api: generated::Client,
    /// Presigned URLs carry their own signature; S3 rejects a second `Authorization`.
    downloads: reqwest::Client,
}

impl ApiClient {
    pub fn new(environment: Environment, credential: Credential) -> Result<Self> {
        let mut bearer = HeaderValue::from_str(&format!("Bearer {}", credential.bearer()))
            .map_err(|_| Error::Decode {
                what: "saved login",
                detail: "the session is not a valid header value".into(),
            })?;
        bearer.set_sensitive(true);
        let api = reqwest::Client::builder()
            .default_headers(HeaderMap::from_iter([(AUTHORIZATION, bearer)]))
            .connect_timeout(std::time::Duration::from_secs(15))
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(transport)?;
        let base = format!(
            "{}/rpc/api/v1",
            environment.api_origin.as_str().trim_end_matches('/')
        );
        Ok(Self {
            api: generated::Client::new_with_client(&base, api),
            downloads: reqwest::Client::builder().build().map_err(transport)?,
            environment,
        })
    }

    // shortcut: pages through tasks.list and matches the slug locally, because the contract
    // has no lookup by slug; add a `slug` filter to tasks.list when users hold thousands of tasks.
    pub async fn resolve_task(&self, slug: &str) -> Result<TaskId> {
        for page in 0.. {
            let body = types::TasksListBody {
                limit: TASK_PAGE_SIZE,
                offset: page * TASK_PAGE_SIZE.get() as i64,
                user_id: None,
            };
            let rows = self.call(self.api.tasks_list(&body).await)?.rows;
            if let Some(task) = rows.iter().find(|task| task.slug.as_deref() == Some(slug)) {
                return Ok(task.id.to_string());
            }
            if (rows.len() as u64) < TASK_PAGE_SIZE.get() {
                break;
            }
        }
        Err(Error::TaskNotFound(slug.to_owned()))
    }

    /// The task's newest session, the one feedback is delivered to; `None` when it has none.
    pub async fn latest_session(&self, task: &TaskId) -> Result<Option<SessionId>> {
        let body = types::SessionsListBody {
            limit: std::num::NonZeroU64::new(100).expect("non-zero"),
            offset: 0,
            task_id: Some(parse_id("task id", task)?),
            user_id: None,
        };
        let rows = self.call(self.api.sessions_list(&body).await)?.rows;
        // Session ids are UUIDv7, so the largest id is the newest session.
        // shortcut: newest by creation, not the session the web routes to; follow a sessions shape when delivery must track the active one.
        Ok(rows.iter().map(|row| row.id).max().map(|id| id.to_string()))
    }

    /// Presigned URL for an S3-stored artifact (images and HTML mockups).
    pub async fn artifact_download_url(&self, artifact: &ArtifactId) -> Result<Url> {
        let body = types::UploadsDownloadUrlBody {
            artifact_id: parse_id("artifact id", artifact)?,
        };
        let url = self
            .call(self.api.uploads_download_url(&body).await)?
            .download_url;
        Url::parse(&url).map_err(|error| Error::Decode {
            what: "download URL",
            detail: error.to_string(),
        })
    }

    pub async fn fetch_bytes(&self, url: &Url) -> Result<Vec<u8>> {
        let response = self
            .downloads
            .get(url.clone())
            .send()
            .await
            .map_err(transport)?;
        // An expired presigned URL answers 403; that is not a sign-out, so it stays a transport error.
        let status = response.status();
        if !status.is_success() {
            return Err(Error::Transport(format!("download failed with {status}")));
        }
        Ok(response.bytes().await.map_err(transport)?.to_vec())
    }

    pub async fn create_comment(&self, comment: NewComment) -> Result<(CommentId, TxId)> {
        comment.anchor.validate().map_err(|message| Error::Api {
            status: 400,
            code: "INPUT_VALIDATION_FAILED".into(),
            message: message.into(),
        })?;
        let anchor = serde_json::to_value(&comment.anchor)
            .and_then(serde_json::from_value)
            .map_err(|error| Error::Decode {
                what: "comment anchor",
                detail: error.to_string(),
            })?;
        let body = types::CommentsCreateBody {
            anchor_json: Some(anchor),
            artifact_id: parse_id("artifact id", &comment.artifact_id)?,
            commented_upon_block_text: None,
            content_json: None,
            content_text: comment
                .content_text
                .try_into()
                .map_err(|error| invalid("comment text", error))?,
            id: None,
            kind: Some(match comment.kind {
                CommentKind::Comment => types::CommentsCreateBodyKind::Comment,
                CommentKind::Approval => types::CommentsCreateBodyKind::Approval,
                CommentKind::Deletion => types::CommentsCreateBodyKind::Deletion,
            }),
            next_block_text: None,
            previous_block_text: None,
            reply_to_comment_id: comment
                .parent_id
                .as_deref()
                .map(|id| parse_id("parent comment id", id))
                .transpose()?,
        };
        let created = self.call(self.api.comments_create(&body).await)?;
        Ok((
            created.comment_id.to_string(),
            parse_txid(&created.transaction_id)?,
        ))
    }

    /// Soft-deletes a comment; on a V2 thread root the server deletes the whole thread. Only
    /// the author may, except public-share comments, which need task edit access.
    pub async fn delete_comment(&self, comment: &CommentId) -> Result<TxId> {
        let body = types::CommentsDeleteBody {
            comment_id: parse_id("comment id", comment)?,
        };
        let deleted = self.call(self.api.comments_delete(&body).await)?;
        parse_txid(&deleted.transaction_id)
    }

    /// The signed-in user's id, the value comments carry as their author.
    pub async fn current_user_id(&self) -> Result<String> {
        Ok(self.call(self.api.auth_session_me().await)?.user.id)
    }

    pub async fn resolve_comments(
        &self,
        artifact: &ArtifactId,
        roots: &[CommentId],
    ) -> Result<TxId> {
        let body = types::CommentsResolveBatchBody {
            artifact_id: parse_id("artifact id", artifact)?,
            root_comment_ids: roots
                .iter()
                .map(|id| parse_id("comment id", id))
                .collect::<Result<_>>()?,
        };
        let resolved = self.call(self.api.comments_resolve_batch(&body).await)?;
        parse_txid(&resolved.transaction_id)
    }

    /// Sends exported feedback to the task's session, as the web's delivery tray does.
    pub async fn deliver_feedback(
        &self,
        session: &SessionId,
        intent: DeliveryIntent,
        markdown: &str,
    ) -> Result<ContinueOutcome> {
        let intent = match intent {
            DeliveryIntent::Send => ContinueIntent::Send,
            DeliveryIntent::Queue => ContinueIntent::Queue,
        };
        self.continue_session(session, intent, markdown).await
    }

    /// `sessions.v2.continue` with client message and event ids, so a retry cannot queue twice.
    pub async fn continue_session(
        &self,
        session: &SessionId,
        intent: ContinueIntent,
        text: &str,
    ) -> Result<ContinueOutcome> {
        let body = types::SessionsV2ContinueBody {
            event_id: Some(Uuid::now_v7()),
            intent: match intent {
                ContinueIntent::Send => types::SessionsV2ContinueBodyIntent::Send,
                ContinueIntent::Queue => types::SessionsV2ContinueBodyIntent::Queue,
                ContinueIntent::InterruptAndSend => {
                    types::SessionsV2ContinueBodyIntent::InterruptAndSend
                }
            },
            message_id: Some(Uuid::now_v7()),
            session_id: parse_id("session id", session)?,
            text: text
                .try_into()
                .map_err(|error| invalid("message text", error))?,
        };
        Ok(
            match self.call(self.api.sessions_v2_continue(&body).await)? {
                types::SessionsV2ContinueResponse::Queued { transaction_id } => {
                    ContinueOutcome::Queued(parse_txid(&transaction_id)?)
                }
                types::SessionsV2ContinueResponse::Continued { transaction_id } => {
                    ContinueOutcome::Continued(parse_txid(&transaction_id)?)
                }
                types::SessionsV2ContinueResponse::Rejected { reason } => {
                    ContinueOutcome::Rejected(reason.to_string())
                }
            },
        )
    }

    pub async fn interrupt_session(&self, session: &SessionId) -> Result<TxId> {
        let body = types::SessionsInterruptBody {
            session_id: parse_id("session id", session)?,
        };
        parse_txid(
            &self
                .call(self.api.sessions_interrupt(&body).await)?
                .transaction_id,
        )
    }

    /// The daemon applies the new mode to a running session without a restart. It does not
    /// answer approvals already waiting.
    pub async fn set_permissions_mode(
        &self,
        session: &SessionId,
        mode: PermissionsMode,
    ) -> Result<TxId> {
        let body = types::SessionsUpdateBody {
            session_id: parse_id("session id", session)?,
            permissions_mode: Some(match mode {
                PermissionsMode::Default => types::SessionsUpdateBodyPermissionsMode::Default,
                PermissionsMode::AcceptEdits => {
                    types::SessionsUpdateBodyPermissionsMode::AcceptEdits
                }
                PermissionsMode::Auto => types::SessionsUpdateBodyPermissionsMode::Auto,
                PermissionsMode::Bypass => types::SessionsUpdateBodyPermissionsMode::Bypass,
            }),
            archived: None,
            coding_agent: None,
            effort: None,
            fast_mode: None,
            host_id: None,
            model: None,
            prompt: None,
            provider: None,
            task_id: None,
            title: None,
            working_directory: None,
        };
        parse_txid(
            &self
                .call(self.api.sessions_update(&body).await)?
                .transaction_id,
        )
    }

    /// Fails with `QUEUED_MESSAGE_UPDATE_FAILED` once the message was delivered.
    pub async fn update_queued_message(
        &self,
        session: &SessionId,
        message: &QueuedMessageId,
        text: &str,
    ) -> Result<TxId> {
        let body = types::SessionsQueuedMessagesUpdateBody {
            queued_message_id: parse_id("queued message id", message)?,
            session_id: parse_id("session id", session)?,
            text: text
                .try_into()
                .map_err(|error| invalid("message text", error))?,
        };
        let updated = self.call(self.api.sessions_queued_messages_update(&body).await)?;
        parse_txid(&updated.transaction_id)
    }

    pub async fn delete_queued_message(
        &self,
        session: &SessionId,
        message: &QueuedMessageId,
    ) -> Result<TxId> {
        let body = types::SessionsQueuedMessagesDeleteBody {
            queued_message_id: parse_id("queued message id", message)?,
            session_id: parse_id("session id", session)?,
        };
        let deleted = self.call(self.api.sessions_queued_messages_delete(&body).await)?;
        parse_txid(&deleted.transaction_id)
    }

    /// Fails with `QUEUED_MESSAGE_SEND_FAILED` (409) once the message was delivered.
    pub async fn send_queued_message_now(
        &self,
        session: &SessionId,
        message: &QueuedMessageId,
    ) -> Result<TxId> {
        let body = types::SessionsQueuedMessagesSendNowBody {
            queued_message_id: parse_id("queued message id", message)?,
            session_id: parse_id("session id", session)?,
        };
        let sent = self.call(self.api.sessions_queued_messages_send_now(&body).await)?;
        parse_txid(&sent.transaction_id)
    }

    pub async fn resolve_approval(
        &self,
        approval: &ApprovalId,
        decision: ApprovalDecision,
    ) -> Result<TxId> {
        let body = types::ApprovalsResolveBody {
            applied_suggestions: Vec::new(),
            approval_id: parse_id("approval id", approval)?,
            comment: None,
            decision: match decision {
                ApprovalDecision::Approve => types::ApprovalsResolveBodyDecision::Approve,
                ApprovalDecision::Deny => types::ApprovalsResolveBodyDecision::Deny,
            },
        };
        parse_txid(
            &self
                .call(self.api.approvals_resolve(&body).await)?
                .transaction_id,
        )
    }

    pub async fn launch_draft(&self, launch: LaunchDraft) -> Result<TxId> {
        let workflow_type = match launch.workflow {
            Workflow::Freeform => "freeform",
            Workflow::Rpi { .. } => "outline_only",
            Workflow::PrdTdd { .. } => "prd_tdd",
        };
        let mut first_session = serde_json::json!({
            "id": launch.session_id,
            "eventId": launch.event_id,
            "title": launch.title,
            "text": launch.first_message,
            "workingDirectory": launch.working_directory,
            "hostId": launch.host_id,
            "codingAgent": launch.coding_agent,
        });
        // An absent field takes the contract's default, which `null` would not.
        if let Some(model) = launch.model {
            first_session["model"] = model.into();
        }
        if let Some(mode) = launch.permissions_mode {
            first_session["permissionsMode"] = mode.into();
        }
        let mut body = serde_json::json!({
            "draftId": launch.task_id,
            "name": launch.title,
            "slug": launch.slug,
            "defaultWorkingDirectory": launch.working_directory,
            "taskContent": launch.task_prompt,
            "workflowType": workflow_type,
            "firstSession": first_session,
        });
        if let (Some(body), serde_json::Value::Object(flags)) =
            (body.as_object_mut(), auto_advance_flags(launch.workflow))
        {
            body.extend(flags);
        }
        let body: types::TasksLaunchDraftBody = from_json("launch", body)?;
        parse_txid(
            &self
                .call(self.api.tasks_launch_draft(&body).await)?
                .transaction_id,
        )
    }

    pub async fn fork_session(&self, fork: ForkSession) -> Result<TxId> {
        let body: types::SessionsForkBody = from_json(
            "fork",
            serde_json::json!({
                "id": fork.session_id,
                "eventId": fork.event_id,
                "sourceSessionId": fork.source,
                "forkAtEventId": fork.fork_at_event,
                "text": fork.text,
                "title": null,
                "archiveSource": fork.archive_source,
            }),
        )?;
        parse_txid(
            &self
                .call(self.api.sessions_fork(&body).await)?
                .transaction_id,
        )
    }

    pub async fn launch_session(&self, launch: LaunchSession) -> Result<TxId> {
        let mut body = serde_json::json!({
            "id": launch.session_id,
            "eventId": launch.event_id,
            "taskId": launch.task_id,
            "text": launch.prompt,
            "workingDirectory": launch.working_directory,
            "hostId": launch.host_id,
            "codingAgent": launch.coding_agent,
        });
        if let Some(model) = launch.model {
            body["model"] = model.into();
        }
        let body: types::SessionsLaunchBody = from_json("launch", body)?;
        parse_txid(
            &self
                .call(self.api.sessions_launch(&body).await)?
                .transaction_id,
        )
    }

    /// Archives or restores a task; `cascade_to_sessions` does the same to all its sessions.
    pub async fn archive_task(
        &self,
        task: &TaskId,
        archived: bool,
        cascade_to_sessions: bool,
    ) -> Result<TxId> {
        let body = types::TasksArchiveBody {
            task_id: parse_id("task id", task)?,
            archived,
            cascade_to_sessions,
        };
        parse_txid(
            &self
                .call(self.api.tasks_archive(&body).await)?
                .transaction_id,
        )
    }

    pub async fn rename_session(&self, session: &SessionId, title: &str) -> Result<TxId> {
        let body: types::SessionsUpdateBody = from_json(
            "rename",
            serde_json::json!({ "sessionId": session, "title": title }),
        )?;
        parse_txid(
            &self
                .call(self.api.sessions_update(&body).await)?
                .transaction_id,
        )
    }

    pub async fn set_session_archived(&self, session: &SessionId, archived: bool) -> Result<TxId> {
        let body: types::SessionsUpdateBody = from_json(
            "archive",
            serde_json::json!({ "sessionId": session, "archived": archived }),
        )?;
        parse_txid(
            &self
                .call(self.api.sessions_update(&body).await)?
                .transaction_id,
        )
    }

    /// Sets one auto-advance switch. The server writes the owner's task row, or the caller's
    /// `task_user_settings` row, so await the txid on the shape that matches.
    pub async fn set_auto_advance(
        &self,
        task: &TaskId,
        step: crate::auto_advance::Step,
        on: bool,
    ) -> Result<TxId> {
        let body: types::TasksUpdateBody = from_json(
            "auto-advance",
            serde_json::json!({ "taskId": task, step.api_field(): on }),
        )?;
        parse_txid(
            &self
                .call(self.api.tasks_update(&body).await)?
                .transaction_id,
        )
    }

    /// Model, effort, and fast mode in one write, so the session never holds a new model with an
    /// effort or fast mode it does not support. `None` leaves a field as it is; an effort of
    /// `Some(None)` clears it.
    pub async fn set_session_model(
        &self,
        session: &SessionId,
        model: &str,
        effort: Option<Option<&str>>,
        fast_mode: Option<bool>,
    ) -> Result<TxId> {
        let mut body = serde_json::json!({ "sessionId": session, "model": model });
        if let Some(effort) = effort {
            body["effort"] = serde_json::json!(effort);
        }
        if let Some(fast_mode) = fast_mode {
            body["fastMode"] = serde_json::json!(fast_mode);
        }
        // The generated body drops a null effort, and a null is how the contract clears one.
        let response = self
            .api
            .client()
            .post(format!("{}/sessions/update", self.api.baseurl()))
            .json(&body)
            .send()
            .await
            .map_err(transport)?;
        let result = if response.status().is_success() {
            generated::ResponseValue::<types::SessionsUpdateResponse>::from_response(response).await
        } else {
            match generated::ResponseValue::<types::OrpcError>::from_response(response).await {
                Ok(error) => Err(generated::Error::ErrorResponse(error)),
                Err(error) => Err(error),
            }
        };
        parse_txid(&self.call(result)?.transaction_id)
    }

    pub async fn rename_task(&self, task: &TaskId, name: &str) -> Result<TxId> {
        let body: types::TasksUpdateBody = from_json(
            "rename",
            serde_json::json!({ "taskId": task, "name": name }),
        )?;
        parse_txid(
            &self
                .call(self.api.tasks_update(&body).await)?
                .transaction_id,
        )
    }

    /// Every member of the user's organization, as `useOrgMembers` lists them.
    pub async fn org_members(&self) -> Result<Vec<Member>> {
        let members = self
            .call(
                self.api
                    .organization_members_list(&Default::default())
                    .await,
            )?
            .members;
        Ok(members
            .into_iter()
            .map(|member| {
                let name = [member.first_name, member.last_name]
                    .into_iter()
                    .flatten()
                    .filter(|part| !part.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ");
                Member {
                    display_name: if name.is_empty() {
                        member.email.clone()
                    } else {
                        name
                    },
                    id: member.id,
                    email: member.email,
                }
            })
            .collect())
    }

    pub async fn user_launch_settings(&self) -> Result<UserLaunchSettings> {
        let settings = self
            .call(self.api.auth_user_settings_get(&Default::default()).await)?
            .user_settings;
        Ok(UserLaunchSettings {
            coding_agent: Some(settings.default_agent.to_string()),
            model: Some(settings.default_model),
        })
    }

    /// Asks the host's daemon to report the skills and commands of `workspace`, which then
    /// arrive on the agent slash commands shape (ADR-48). Returns whether the daemon was asked.
    pub async fn discover_workspace_commands(&self, host: &str, workspace: &str) -> Result<bool> {
        let body: types::AgentCommandsDiscoverWorkspaceBody = from_json(
            "discover workspace commands",
            serde_json::json!({ "hostId": host, "agent": "claude", "workspacePath": workspace }),
        )?;
        Ok(self
            .call(self.api.agent_commands_discover_workspace(&body).await)?
            .requested)
    }

    /// Creates or refills the session's durable stream before it is read (ADR-37, stage two).
    pub async fn hydrate_session_stream(&self, session: &SessionId) -> Result<()> {
        let body = types::DurableStreamsSessionsGetOrHydrateBody {
            session_ids: vec![parse_id("session id", session)?],
        };
        // The web's useStreamDB retry: a session row can reach the client before the API
        // sees it, so NOT_FOUND is retried with a short capped backoff.
        let mut retries = 0;
        loop {
            match self.call(
                self.api
                    .durable_streams_sessions_get_or_hydrate(&body)
                    .await,
            ) {
                Err(Error::Api { code, .. })
                    if code == "NOT_FOUND" && retries < HYDRATION_MAX_RETRIES =>
                {
                    tokio::time::sleep(hydration_delay(retries)).await;
                    retries += 1;
                }
                result => return result.map(drop),
            }
        }
    }

    fn call<T>(
        &self,
        result: std::result::Result<
            generated::ResponseValue<T>,
            generated::Error<types::OrpcError>,
        >,
    ) -> Result<T> {
        result
            .map(generated::ResponseValue::into_inner)
            .map_err(|error| map_error(error, || self.environment.login_command()))
    }
}

fn map_error(
    error: generated::Error<types::OrpcError>,
    login_command: impl FnOnce() -> String,
) -> Error {
    use generated::Error as E;
    // A 403 with data is a domain refusal (for example "Only the comment author can delete"),
    // not a revoked login.
    let refusal = matches!(&error, E::ErrorResponse(response)
        if response.status().as_u16() == 403 && response.data.as_ref().is_some_and(|data| !data.is_null()));
    if let Some(status) = error.status()
        && (status == 401 || status == 403)
        && !refusal
    {
        return Error::SignedOut {
            login_command: login_command(),
        };
    }
    match error {
        E::ErrorResponse(response) => {
            let status = response.status().as_u16();
            let body = response.into_inner();
            // oRPC puts the field-level reason in `data` (for example the failed zod refinement).
            let message = match body.data {
                Some(data) if !data.is_null() => format!("{} {data}", body.message),
                _ => body.message,
            };
            Error::Api {
                status,
                code: body.code,
                message,
            }
        }
        E::UnexpectedResponse(response) => Error::Api {
            status: response.status().as_u16(),
            code: "UNEXPECTED_RESPONSE".into(),
            message: "the API answered with a status the contract does not list".into(),
        },
        E::InvalidResponsePayload(_, error) => Error::Decode {
            what: "API response",
            detail: error.to_string(),
        },
        other => Error::Transport(other.to_string()),
    }
}

/// A body the contract rejects before it is sent, worded like the server's own refusal.
fn invalid(what: &str, error: impl std::fmt::Display) -> Error {
    Error::Api {
        status: 400,
        code: "INPUT_VALIDATION_FAILED".into(),
        message: format!("{what}: {error}"),
    }
}

/// Builds a generated body from JSON, so absent fields take the contract's defaults and
/// enum and length rules are checked by the generated types.
fn from_json<T: serde::de::DeserializeOwned>(what: &str, value: serde_json::Value) -> Result<T> {
    serde_json::from_value(value).map_err(|error| invalid(what, error))
}

fn transport(error: reqwest::Error) -> Error {
    Error::Transport(error.to_string())
}

fn parse_id(what: &'static str, id: &str) -> Result<Uuid> {
    Uuid::parse_str(id).map_err(|error| Error::Decode {
        what,
        detail: format!("{id:?}: {error}"),
    })
}

/// Writes return `pg_current_xact_id()::text`, an `xid8` that always fits in a `u64`.
fn parse_txid(text: &str) -> Result<TxId> {
    text.parse().map(TxId).map_err(|error| Error::Decode {
        what: "transaction id",
        detail: format!("{text:?}: {error}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn orpc_error(status: u16, body: serde_json::Value) -> generated::Error<types::OrpcError> {
        let response = reqwest::Response::from(
            http::Response::builder()
                .status(status)
                .body(body.to_string())
                .expect("valid response"),
        );
        let headers = response.headers().clone();
        let status = response.status();
        generated::Error::ErrorResponse(generated::ResponseValue::new(
            serde_json::from_value(body).expect("an oRPC error body"),
            status,
            headers,
        ))
    }

    #[test]
    fn unauthorized_and_forbidden_mean_signed_out() {
        for status in [401, 403] {
            let error = orpc_error(
                status,
                serde_json::json!({"defined": false, "code": "UNAUTHORIZED", "status": status, "message": "Unauthorized"}),
            );
            assert!(
                matches!(map_error(error, || "openlayer login".into()), Error::SignedOut { login_command } if login_command == "openlayer login"),
                "status {status}"
            );
        }
    }

    #[test]
    fn a_forbidden_with_a_reason_is_a_refusal_not_a_sign_out() {
        // Given the 403 the server sends when someone else's comment is deleted
        let error = orpc_error(
            403,
            serde_json::json!({"defined": true, "code": "FORBIDDEN", "status": 403, "message": "Forbidden", "data": {"message": "Only the comment author can delete"}}),
        );
        // Then it maps to an API error that keeps the reason
        match map_error(error, || unreachable!("not a sign-out")) {
            Error::Api {
                status: 403,
                message,
                ..
            } => assert!(message.contains("Only the comment author"), "{message}"),
            other => panic!("expected Error::Api, got {other:?}"),
        }
    }

    #[test]
    fn orpc_validation_error_keeps_code_status_and_reason() {
        // Given the 400 the server sends for an anchor offset past its block text
        let error = orpc_error(
            400,
            serde_json::json!({
                "defined": true,
                "code": "INPUT_VALIDATION_FAILED",
                "status": 400,
                "message": "Input validation failed",
                "data": {"fieldErrors": {"anchorJson": ["start.offset exceeds start.blockText length"]}}
            }),
        );
        // When it is mapped, then the code, status, and field reason all survive
        let Error::Api {
            status,
            code,
            message,
        } = map_error(error, || unreachable!("not a sign-out"))
        else {
            panic!("expected Error::Api");
        };
        assert_eq!((status, code.as_str()), (400, "INPUT_VALIDATION_FAILED"));
        assert!(
            message.contains("start.offset exceeds start.blockText length"),
            "{message}"
        );
    }

    #[test]
    fn txid_parses_xid8_text_and_rejects_anything_else() {
        assert_eq!(parse_txid("576731").unwrap(), TxId(576731));
        assert_eq!(parse_txid("18446744073709551615").unwrap(), TxId(u64::MAX));
        for bad in ["", "-1", "57 6731", "0x10"] {
            assert!(
                matches!(
                    parse_txid(bad),
                    Err(Error::Decode {
                        what: "transaction id",
                        ..
                    })
                ),
                "{bad:?}"
            );
        }
    }

    /// A minimal HTTP/1.1 API that answers requests in order with `(status, json body)` and
    /// records each request's path and JSON body.
    async fn scripted_api(
        replies: Vec<(u16, serde_json::Value)>,
    ) -> (
        ApiClient,
        std::sync::Arc<std::sync::Mutex<Vec<(String, serde_json::Value)>>>,
    ) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            for (status, body) in replies {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut buffer = [0_u8; 4096];
                let head_end = loop {
                    let read = socket.read(&mut buffer).await.unwrap();
                    request.extend_from_slice(&buffer[..read]);
                    if let Some(at) = request.windows(4).position(|w| w == b"\r\n\r\n") {
                        break at + 4;
                    }
                };
                let head = String::from_utf8_lossy(&request[..head_end]).into_owned();
                let length: usize = head
                    .lines()
                    .find_map(|line| {
                        line.to_lowercase()
                            .strip_prefix("content-length:")
                            .map(str::to_owned)
                    })
                    .map_or(0, |value| value.trim().parse().unwrap());
                while request.len() < head_end + length {
                    let read = socket.read(&mut buffer).await.unwrap();
                    request.extend_from_slice(&buffer[..read]);
                }
                let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
                let sent = serde_json::from_slice(&request[head_end..]).unwrap_or_default();
                log.lock().unwrap().push((path, sent));
                let body = body.to_string();
                let reply = format!(
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        let environment = Environment {
            name: "local".into(),
            api_origin: origin.clone(),
            sync_origin: origin,
            home: std::path::PathBuf::new(),
        };
        let client = ApiClient::new(environment, Credential("test-session".into())).unwrap();
        (client, seen)
    }

    const SESSION: &str = "019b1c2d-0000-7000-8000-000000000001";
    const MESSAGE: &str = "019b1c2d-0000-7000-8000-000000000002";

    fn uuid_v7(value: &serde_json::Value) -> bool {
        value
            .as_str()
            .and_then(|text| Uuid::parse_str(text).ok())
            .is_some_and(|id| id.get_version_num() == 7)
    }

    #[tokio::test]
    async fn continue_keeps_queued_continued_and_rejected_apart() {
        // Given the three results sessions.v2.continue can answer with
        let (api, seen) = scripted_api(vec![
            (
                200,
                serde_json::json!({"kind": "queued", "transactionId": "11"}),
            ),
            (
                200,
                serde_json::json!({"kind": "continued", "transactionId": "12"}),
            ),
            (
                200,
                serde_json::json!({"kind": "rejected", "reason": "forbidden"}),
            ),
        ])
        .await;
        let session = SESSION.to_owned();
        // When text is sent three times
        let queued = api
            .continue_session(&session, ContinueIntent::Queue, "a")
            .await;
        let continued = api
            .deliver_feedback(&session, DeliveryIntent::Send, "b")
            .await;
        let rejected = api
            .continue_session(&session, ContinueIntent::InterruptAndSend, "c")
            .await;
        // Then each result keeps its kind, so the caller confirms on the right shape
        assert_eq!(queued.unwrap(), ContinueOutcome::Queued(TxId(11)));
        assert_eq!(continued.unwrap(), ContinueOutcome::Continued(TxId(12)));
        assert_eq!(
            rejected.unwrap(),
            ContinueOutcome::Rejected("forbidden".into())
        );
        // And every request carries fresh client UUIDv7 message and event ids
        let seen = seen.lock().unwrap();
        let intents: Vec<_> = seen
            .iter()
            .map(|(_, body)| body["intent"].clone())
            .collect();
        assert_eq!(intents, ["queue", "send", "interrupt_and_send"]);
        for (path, body) in seen.iter() {
            assert_eq!(path, "/rpc/api/v1/sessions/v2/continue");
            assert!(
                uuid_v7(&body["messageId"]) && uuid_v7(&body["eventId"]),
                "{body}"
            );
        }
        assert_ne!(seen[0].1["messageId"], seen[1].1["messageId"]);
    }

    #[tokio::test]
    async fn queued_message_writes_name_the_session_and_the_message() {
        // Given the server accepts update, delete, and send-now
        let (api, seen) = scripted_api(vec![
            (
                200,
                serde_json::json!({"success": true, "transactionId": "21"}),
            ),
            (
                200,
                serde_json::json!({"success": true, "transactionId": "22"}),
            ),
            (
                200,
                serde_json::json!({"success": true, "transactionId": "23"}),
            ),
        ])
        .await;
        let (session, message) = (SESSION.to_owned(), MESSAGE.to_owned());
        // When each is called, then each returns its own txid
        assert_eq!(
            api.update_queued_message(&session, &message, "edited")
                .await
                .unwrap(),
            TxId(21)
        );
        assert_eq!(
            api.delete_queued_message(&session, &message).await.unwrap(),
            TxId(22)
        );
        assert_eq!(
            api.send_queued_message_now(&session, &message)
                .await
                .unwrap(),
            TxId(23)
        );
        let seen = seen.lock().unwrap();
        let paths: Vec<_> = seen.iter().map(|(path, _)| path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "/rpc/api/v1/sessions/queuedMessages/update",
                "/rpc/api/v1/sessions/queuedMessages/delete",
                "/rpc/api/v1/sessions/queuedMessages/sendNow",
            ]
        );
        for (_, body) in seen.iter() {
            assert_eq!(
                (body["sessionId"].as_str(), body["queuedMessageId"].as_str()),
                (Some(SESSION), Some(MESSAGE))
            );
        }
        assert_eq!(seen[0].1["text"], "edited");
    }

    #[tokio::test]
    async fn an_already_delivered_queued_message_keeps_the_server_code() {
        // Given the 409 the server sends when the message was delivered meanwhile
        let (api, _) = scripted_api(vec![(
            409,
            serde_json::json!({"defined": true, "code": "QUEUED_MESSAGE_SEND_FAILED", "status": 409,
                "message": "Queued message is no longer pending", "data": {"reason": "already_delivered"}}),
        )])
        .await;
        // Then the caller can tell it apart from a transport failure
        let error = api
            .send_queued_message_now(&SESSION.to_owned(), &MESSAGE.to_owned())
            .await
            .unwrap_err();
        assert!(
            matches!(&error, Error::Api { status: 409, code, message } if code == "QUEUED_MESSAGE_SEND_FAILED" && message.contains("already_delivered")),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn interrupt_and_approval_answers_return_their_txids() {
        let (api, seen) = scripted_api(vec![
            (
                200,
                serde_json::json!({"success": true, "transactionId": "31"}),
            ),
            (
                200,
                serde_json::json!({"success": true, "transactionId": "32"}),
            ),
        ])
        .await;
        assert_eq!(
            api.interrupt_session(&SESSION.to_owned()).await.unwrap(),
            TxId(31)
        );
        assert_eq!(
            api.resolve_approval(&MESSAGE.to_owned(), ApprovalDecision::Deny)
                .await
                .unwrap(),
            TxId(32)
        );
        let seen = seen.lock().unwrap();
        assert_eq!(seen[0].0, "/rpc/api/v1/sessions/interrupt");
        assert_eq!(seen[0].1, serde_json::json!({"sessionId": SESSION}));
        assert_eq!(seen[1].0, "/rpc/api/v1/approvals/resolve");
        assert_eq!(
            seen[1].1,
            serde_json::json!({"approvalId": MESSAGE, "decision": "deny"})
        );
    }

    #[tokio::test]
    async fn setting_the_permissions_mode_sends_only_the_mode() {
        // Given the server accepts two updates
        let (api, seen) = scripted_api(vec![
            (
                200,
                serde_json::json!({"success": true, "transactionId": "41"}),
            ),
            (
                200,
                serde_json::json!({"success": true, "transactionId": "42"}),
            ),
        ])
        .await;
        // When bypass is set, then cleared, then each returns its txid
        let session = SESSION.to_owned();
        assert_eq!(
            api.set_permissions_mode(&session, PermissionsMode::Bypass)
                .await
                .unwrap(),
            TxId(41)
        );
        assert_eq!(
            api.set_permissions_mode(&session, PermissionsMode::Default)
                .await
                .unwrap(),
            TxId(42)
        );
        // And no other session field is sent, so nothing else is overwritten
        let seen = seen.lock().unwrap();
        assert_eq!(seen[0].0, "/rpc/api/v1/sessions/update");
        assert_eq!(
            seen[0].1,
            serde_json::json!({"sessionId": SESSION, "permissionsMode": "bypass"})
        );
        assert_eq!(
            seen[1].1,
            serde_json::json!({"sessionId": SESSION, "permissionsMode": "default"})
        );
    }

    fn not_found() -> (u16, serde_json::Value) {
        (
            404,
            serde_json::json!({"defined": false, "code": "NOT_FOUND", "status": 404, "message": "Session not found"}),
        )
    }

    #[tokio::test]
    async fn hydration_retries_not_found_until_the_session_is_visible() {
        // Given a session the API does not see yet on the first two calls
        let (api, seen) = scripted_api(vec![
            not_found(),
            not_found(),
            (200, serde_json::json!({"streams": [{"sessionId": SESSION, "status": "hydrated", "eventCount": 3}]})),
        ])
        .await;
        // When the stream is hydrated, then it succeeds on the third call
        api.hydrate_session_stream(&SESSION.to_owned())
            .await
            .unwrap();
        assert_eq!(seen.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn hydration_gives_up_at_once_on_anything_but_not_found() {
        // Given a refusal that waiting cannot fix
        let (api, seen) = scripted_api(vec![(
            400,
            serde_json::json!({"defined": false, "code": "BAD_REQUEST", "status": 400, "message": "Bad request"}),
        )])
        .await;
        // Then the first error is returned without a retry
        let error = api
            .hydrate_session_stream(&SESSION.to_owned())
            .await
            .unwrap_err();
        assert!(
            matches!(&error, Error::Api { code, .. } if code == "BAD_REQUEST"),
            "{error:?}"
        );
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn hydration_backoff_matches_use_stream_db() {
        let delays: Vec<_> = (0..4)
            .map(|retry| hydration_delay(retry).as_millis())
            .collect();
        assert_eq!(delays, [150, 300, 500, 500]);
        assert_eq!(hydration_delay(HYDRATION_MAX_RETRIES).as_millis(), 500);
    }

    fn launch_draft(workflow: Workflow) -> LaunchDraft {
        LaunchDraft {
            task_id: "019b1c2d-0000-7000-8000-00000000000a".into(),
            session_id: SESSION.into(),
            event_id: MESSAGE.into(),
            title: "Fix the login".into(),
            slug: "fix-the-login-x7k2".into(),
            task_prompt: "The login fails".into(),
            first_message: "use the rpi:create-research-questions skill for .openlayer/tasks/fix-the-login-x7k2".into(),
            workflow,
            permissions_mode: Some("bypass".into()),
            host_id: "host-1".into(),
            working_directory: "/work/app".into(),
            coding_agent: "claude".into(),
            model: None,
        }
    }

    /// Launch tests check the request only, so the reply needs no contract-shaped task row.
    fn refused() -> (u16, serde_json::Value) {
        (
            400,
            serde_json::json!({"defined": false, "code": "STOP", "status": 400, "message": "stop"}),
        )
    }

    #[tokio::test]
    async fn launch_draft_sends_the_web_launcher_fields() {
        // Given a PRD/TDD task with auto advance, a freeform task, and an RPI task
        let (api, seen) = scripted_api(vec![refused(), refused(), refused()]).await;
        let _ = api
            .launch_draft(launch_draft(Workflow::PrdTdd { auto_advance: true }))
            .await;
        let mut freeform = launch_draft(Workflow::Freeform);
        freeform.model = Some("sonnet".into());
        freeform.permissions_mode = None;
        let _ = api.launch_draft(freeform).await;
        let _ = api
            .launch_draft(launch_draft(Workflow::Rpi { auto_advance: true }))
            .await;
        let seen = seen.lock().unwrap();
        // Then the PRD/TDD body carries the guided auto-advance flags with worktree timing later
        let (path, prd) = &seen[0];
        assert_eq!(path, "/rpc/api/v1/tasks/launchDraft");
        assert_eq!(prd["draftId"], "019b1c2d-0000-7000-8000-00000000000a");
        assert_eq!(prd["workflowType"], "prd_tdd");
        assert_eq!(prd["worktreeTiming"], "later");
        assert_eq!(prd["taskContent"], "The login fails");
        assert_eq!(prd["defaultWorkingDirectory"], "/work/app");
        for (flag, on) in [
            ("autoAdvanceQuestionsToResearch", true),
            ("autoAdvanceResearchToDesign", true),
            ("autoAdvanceAfterPlan", false),
            ("autoAdvanceWorktreeToImplementation", true),
            ("autoAdvanceImplementationToPr", false),
        ] {
            assert_eq!(prd[flag], on, "{flag}");
        }
        let first = &prd["firstSession"];
        assert_eq!(
            (first["id"].as_str(), first["eventId"].as_str()),
            (Some(SESSION), Some(MESSAGE))
        );
        assert_eq!(
            first["text"],
            launch_draft(Workflow::Freeform).first_message
        );
        assert_eq!(first["permissionsMode"], "bypass");
        // And an absent model takes the contract's default instead of null
        assert_eq!(first["model"], "opus");
        // And freeform without auto advance turns every flag off and keeps the chosen model
        let free = &seen[1].1;
        assert_eq!(free["workflowType"], "freeform");
        assert_eq!(free["autoAdvanceImplementationToPr"], false);
        assert_eq!(free["firstSession"]["model"], "sonnet");
        assert_eq!(free["firstSession"]["permissionsMode"], "default");
        // And RPI is stored as outline_only, the type the web's RPI choice resolves to
        assert_eq!(seen[2].1["workflowType"], "outline_only");
    }

    #[tokio::test]
    async fn fork_sends_the_source_the_fork_point_and_the_new_ids() {
        // Given a fork of a session before one of its user messages, archiving the source
        let (api, seen) = scripted_api(vec![refused()]).await;
        let _ = api
            .fork_session(ForkSession {
                session_id: "019b1c2d-0000-7000-8000-0000000000f1".into(),
                event_id: "019b1c2d-0000-7000-8000-0000000000f2".into(),
                source: SESSION.into(),
                fork_at_event: MESSAGE.into(),
                text: "Try the other approach".into(),
                archive_source: true,
            })
            .await;
        // Then the body names them as the web's fork mode does, with no title
        let seen = seen.lock().unwrap();
        let (path, body) = &seen[0];
        assert_eq!(path, "/rpc/api/v1/sessions/fork");
        assert_eq!(body["id"], "019b1c2d-0000-7000-8000-0000000000f1");
        assert_eq!(body["eventId"], "019b1c2d-0000-7000-8000-0000000000f2");
        assert_eq!(body["sourceSessionId"], SESSION);
        assert_eq!(body["forkAtEventId"], MESSAGE);
        assert_eq!(body["text"], "Try the other approach");
        assert_eq!(body["title"], serde_json::Value::Null);
        assert_eq!(body["archiveSource"], true);
    }

    const TASK: &str = "019b1c2d-0000-7000-8000-00000000000a";

    #[tokio::test]
    async fn archive_and_rename_send_the_task_and_return_their_txids() {
        // Given a server that accepts an archive and a rename
        let (api, seen) = scripted_api(vec![
            (
                200,
                serde_json::json!({"transactionId": "21", "success": true, "affectedSessionCount": 2}),
            ),
            (
                200,
                serde_json::json!({"transactionId": "22", "success": true}),
            ),
        ])
        .await;
        let task = TASK.to_owned();
        // When the task is archived with its sessions, then renamed
        let archived = api.archive_task(&task, true, true).await.unwrap();
        let renamed = api.rename_task(&task, "Fix the login page").await.unwrap();
        // Then each returns its txid
        assert_eq!((archived, renamed), (TxId(21), TxId(22)));
        // And the bodies carry what the web's archive and rename send, and nothing else
        let seen = seen.lock().unwrap();
        assert_eq!(seen[0].0, "/rpc/api/v1/tasks/archive");
        assert_eq!(
            seen[0].1,
            serde_json::json!({"taskId": TASK, "archived": true, "cascadeToSessions": true})
        );
        assert_eq!(seen[1].0, "/rpc/api/v1/tasks/update");
        assert_eq!(
            seen[1].1,
            serde_json::json!({"taskId": TASK, "name": "Fix the login page"})
        );
    }

    #[tokio::test]
    async fn an_empty_rename_is_refused_before_it_is_sent() {
        // Given the contract's minimum name length of one
        let (api, seen) = scripted_api(Vec::new()).await;
        // When the name is empty
        let error = api.rename_task(&TASK.to_owned(), "").await.unwrap_err();
        // Then the client refuses it as the server would, without a request
        assert!(
            matches!(&error, Error::Api { status: 400, code, .. } if code == "INPUT_VALIDATION_FAILED"),
            "{error:?}"
        );
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn members_are_named_by_first_and_last_name_else_their_email() {
        // Given members with both names, one name, and none
        let (api, seen) = scripted_api(vec![(
            200,
            serde_json::json!({"members": [
                {"id": "u1", "email": "ana@example.com", "firstName": "Ana", "lastName": "Diaz"},
                {"id": "u2", "email": "bo@example.com", "lastName": "Bo"},
                {"id": "u3", "email": "cy@example.com", "firstName": ""},
            ]}),
        )])
        .await;
        // When the organization's members are listed
        let members = api.org_members().await.unwrap();
        // Then each display name follows the web's rule
        let names: Vec<_> = members
            .iter()
            .map(|member| (member.id.as_str(), member.display_name.as_str()))
            .collect();
        assert_eq!(
            names,
            [("u1", "Ana Diaz"), ("u2", "Bo"), ("u3", "cy@example.com")]
        );
        assert_eq!(
            seen.lock().unwrap()[0].0,
            "/rpc/api/v1/organization/members/list"
        );
    }

    #[tokio::test]
    async fn a_launch_with_an_unknown_agent_is_refused_before_it_is_sent() {
        let (api, seen) = scripted_api(Vec::new()).await;
        let mut launch = launch_draft(Workflow::Freeform);
        launch.coding_agent = "vim".into();
        let error = api.launch_draft(launch).await.unwrap_err();
        assert!(
            matches!(&error, Error::Api { status: 400, code, .. } if code == "INPUT_VALIDATION_FAILED"),
            "{error:?}"
        );
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn launch_session_sends_client_ids_on_the_task() {
        let (api, seen) = scripted_api(vec![refused()]).await;
        let _ = api
            .launch_session(LaunchSession {
                task_id: "019b1c2d-0000-7000-8000-00000000000a".into(),
                session_id: SESSION.into(),
                event_id: MESSAGE.into(),
                prompt: "Next step".into(),
                host_id: "host-1".into(),
                working_directory: "/work/app".into(),
                coding_agent: "codex".into(),
                model: Some("gpt-5".into()),
            })
            .await;
        let seen = seen.lock().unwrap();
        let (path, body) = &seen[0];
        assert_eq!(path, "/rpc/api/v1/sessions/launch");
        assert_eq!(
            (body["id"].as_str(), body["eventId"].as_str()),
            (Some(SESSION), Some(MESSAGE))
        );
        assert_eq!(body["taskId"], "019b1c2d-0000-7000-8000-00000000000a");
        assert_eq!(
            (body["codingAgent"].as_str(), body["model"].as_str()),
            (Some("codex"), Some("gpt-5"))
        );
        assert_eq!(body["text"], "Next step");
    }

    #[tokio::test]
    async fn launch_settings_come_from_the_stored_user_defaults() {
        let (api, _) = scripted_api(vec![(
            200,
            serde_json::json!({
                "effective": {"experimentalSubagentsEnabled": false, "claudeCodeEffectRuntimeEnabled": false,
                    "haikuResearchSubagentsEnabled": false, "linearEnabled": false},
                "userSettings": {"theme": "system", "experimentalSubagentsEnabled": false,
                    "claudeCodeEffectRuntimeEnabled": false, "haikuResearchSubagentsEnabled": false,
                    "defaultModel": "sonnet", "defaultAgent": "codelayer", "preferBatchQueueDelivery": true,
                    "sidebarVariant": "flat", "showTaskPhaseLabels": true, "projectsV2Enabled": false,
                    "experiments": {}, "onboardingDismissedAt": null, "firstTaskCompletedAt": null,
                    "firstStructuredWorkflowCompletedAt": null, "firstInboundCommentReceivedAt": null},
                "orgSettings": {"experimentalSubagentsEnabled": false, "linearIntegrationEnabled": false,
                    "multiplayerPromptingEnabled": false, "haikuResearchSubagentsEnabled": false,
                    "enableCreatingPubliclyShareableLinks": false, "commitTrackingEnabled": false},
                "linearNeedsReauth": false
            }),
        )])
        .await;
        let settings = api.user_launch_settings().await.unwrap();
        assert_eq!(settings.coding_agent.as_deref(), Some("codelayer"));
        assert_eq!(settings.model.as_deref(), Some("sonnet"));
    }
}
