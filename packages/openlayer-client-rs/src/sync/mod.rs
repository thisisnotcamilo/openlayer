//! Electric shape sync through the openlayer electric proxy.
//!
//! One background task per shape keeps a typed snapshot current; readers get a
//! `watch` channel and redraw when it changes. Writes go through the API and are
//! confirmed by waiting for their txid in the stream (ADR-03).

mod rows;
mod shape;

use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::watch;
use url::Url;

use crate::commands::ReportedCommands;
use crate::domain::{
    Approval, Artifact, Comment, ConversationEvent, Host, QueuedMessage, Session, SessionId, Task,
    TaskId, TaskUserSettings, TxId,
};
use crate::environment::{Credential, Environment};
use crate::{Error, Result};
use rows::ShapeRow;
use shape::{Shape, SnapshotBounds};

/// Shapes the client subscribes to. Artifacts, comments, sessions, and session children use
/// per-task or per-session routes, because subset filters are ignored on shapes whose
/// `where` uses subqueries (see the architecture document, follow-up tickets). The other
/// shapes are unscoped, because the client wants every visible row, and comments fall back
/// to unscoped `v2/artifact-comments` on a proxy that answers 404 for the per-task route.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShapeSpec {
    TaskArtifacts(TaskId),
    TaskArtifactComments(TaskId),
    /// The four routes below are ADR-36's, added to the electric proxy for this client.
    TaskSessions(TaskId),
    SessionEvents(SessionId),
    SessionQueuedMessages(SessionId),
    SessionApprovals(SessionId),
    /// Every host the user can see; unscoped, because the client wants all of them.
    Hosts,
    /// The skills and commands each of the user's hosts reported, per agent and workspace.
    AgentSlashCommands,
    /// Every task and every session the user can see, for Home (ADR-50).
    Tasks,
    Sessions,
    /// The user's per-task overrides, which hold a non-owner's auto-advance switches.
    TaskUserSettings,
}

impl ShapeSpec {
    fn path(&self) -> String {
        match self {
            Self::TaskArtifacts(task) => format!("v2/tasks/{task}/artifacts"),
            Self::TaskArtifactComments(task) => format!("v2/tasks/{task}/artifact-comments"),
            Self::TaskSessions(task) => format!("v2/tasks/{task}/sessions"),
            Self::SessionEvents(session) => format!("v2/sessions/{session}/events"),
            Self::SessionQueuedMessages(session) => {
                format!("v2/sessions/{session}/queued-messages")
            }
            Self::SessionApprovals(session) => format!("v2/sessions/{session}/approvals"),
            Self::Hosts => "v2/hosts".to_owned(),
            Self::AgentSlashCommands => "v3/agent-slash-commands".to_owned(),
            Self::Tasks => "v2/tasks".to_owned(),
            Self::Sessions => "v2/sessions".to_owned(),
            Self::TaskUserSettings => "v2/task-user-settings".to_owned(),
        }
    }
}

/// Rows of one shape after the last `up-to-date`, never a torn mid-batch state.
#[derive(Debug)]
pub struct Snapshot<T> {
    pub rows: Vec<T>,
    /// Highest txid applied, for write confirmation.
    pub applied_through: Option<TxId>,
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncStatus {
    Connecting,
    Live,
    Resyncing,
    SignedOut,
    Failed(String),
}

/// Transactions a published snapshot contains: txids seen in changes, plus whatever the
/// initial snapshots already held, so a write that landed before a refetch still confirms.
#[derive(Default)]
struct TxLog {
    seen: HashSet<u64>,
    snapshots: Vec<SnapshotBounds>,
}

impl TxLog {
    fn contains(&self, txid: u64) -> bool {
        self.seen.contains(&txid) || self.snapshots.iter().any(|bounds| bounds.contains(txid))
    }
}

pub struct ShapeHandle<T> {
    snapshot: watch::Receiver<Arc<Snapshot<T>>>,
    status: watch::Receiver<SyncStatus>,
    tx_log: Arc<Mutex<TxLog>>,
    login_command: String,
}

impl<T> ShapeHandle<T> {
    pub fn snapshot(&self) -> watch::Receiver<Arc<Snapshot<T>>> {
        self.snapshot.clone()
    }

    pub fn status(&self) -> watch::Receiver<SyncStatus> {
        self.status.clone()
    }

    /// Resolves once a published snapshot contains the transaction. Await it on the shape the
    /// write touches: a transaction that changes no row of this shape never arrives here.
    pub async fn await_txid(&self, txid: TxId, timeout: Duration) -> Result<()> {
        let mut snapshot = self.snapshot.clone();
        let applied = snapshot.wait_for(|_| {
            self.tx_log
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .contains(txid.0)
        });
        match tokio::time::timeout(timeout, applied).await {
            Ok(Ok(_)) => Ok(()),
            Err(_) => Err(Error::TxIdTimeout(timeout)),
            Ok(Err(_)) => Err(match &*self.status.borrow() {
                SyncStatus::SignedOut => Error::SignedOut {
                    login_command: self.login_command.clone(),
                },
                SyncStatus::Failed(detail) => Error::Sync(detail.clone()),
                _ => Error::Sync("the shape follower stopped".into()),
            }),
        }
    }
}

/// Owns the HTTP client and credential; spawns shape followers on the current runtime.
#[derive(Clone)]
pub struct SyncClient {
    http: reqwest::Client,
    sync_origin: Url,
    credential: Credential,
    login_command: String,
}

impl SyncClient {
    pub fn new(environment: Environment, credential: Credential) -> Result<Self> {
        let http = reqwest::Client::builder()
            // Electric holds a live long-poll for about 20 s; leave headroom before giving up on it.
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|error| Error::Transport(error.to_string()))?;
        let mut sync_origin = environment.sync_origin.clone();
        // Joining relative paths keeps an origin's path prefix only when it ends in a slash.
        if !sync_origin.path().ends_with('/') {
            sync_origin.set_path(&format!("{}/", sync_origin.path()));
        }
        Ok(Self {
            http,
            sync_origin,
            credential,
            login_command: environment.login_command(),
        })
    }

    /// The session durable stream lives on the sync origin and takes the same credential.
    pub(crate) fn stream_endpoint(&self) -> (Url, Credential) {
        (self.sync_origin.clone(), self.credential.clone())
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn artifacts(&self, task: TaskId) -> ShapeHandle<Artifact> {
        self.follow(ShapeSpec::TaskArtifacts(task))
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn comments(&self, task: TaskId) -> ShapeHandle<Comment> {
        self.follow(ShapeSpec::TaskArtifactComments(task))
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn sessions(&self, task: TaskId) -> ShapeHandle<Session> {
        self.follow(ShapeSpec::TaskSessions(task))
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn events(&self, session: SessionId) -> ShapeHandle<ConversationEvent> {
        self.follow(ShapeSpec::SessionEvents(session))
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn queued_messages(&self, session: SessionId) -> ShapeHandle<QueuedMessage> {
        self.follow(ShapeSpec::SessionQueuedMessages(session))
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn approvals(&self, session: SessionId) -> ShapeHandle<Approval> {
        self.follow(ShapeSpec::SessionApprovals(session))
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn hosts(&self) -> ShapeHandle<Host> {
        self.follow(ShapeSpec::Hosts)
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn agent_slash_commands(&self) -> ShapeHandle<ReportedCommands> {
        self.follow(ShapeSpec::AgentSlashCommands)
    }

    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn tasks(&self) -> ShapeHandle<Task> {
        self.follow(ShapeSpec::Tasks)
    }

    /// Every session the user can see, across tasks. Must be called inside a tokio runtime; the
    /// follower stops when every snapshot receiver is dropped.
    pub fn all_sessions(&self) -> ShapeHandle<Session> {
        self.follow(ShapeSpec::Sessions)
    }

    /// Every `task_user_settings` row the user can see; callers keep their own `user_id`'s rows.
    /// Must be called inside a tokio runtime; the follower stops when every snapshot receiver is dropped.
    pub fn task_user_settings(&self) -> ShapeHandle<TaskUserSettings> {
        self.follow(ShapeSpec::TaskUserSettings)
    }

    fn follow<T: ShapeRow>(&self, spec: ShapeSpec) -> ShapeHandle<T> {
        let (snapshot_tx, snapshot) = watch::channel(Arc::new(Snapshot {
            rows: Vec::new(),
            applied_through: None,
            revision: 0,
        }));
        let (status_tx, status) = watch::channel(SyncStatus::Connecting);
        let tx_log = Arc::new(Mutex::new(TxLog::default()));
        let follower = Follower {
            client: self.clone(),
            spec,
            task_filter: None,
            shape: Shape::new(),
            rows: BTreeMap::new(),
            dirty: true,
            pending_txids: Vec::new(),
            pending_snapshots: Vec::new(),
            snapshot_tx: Arc::new(snapshot_tx),
            status_tx,
            tx_log: tx_log.clone(),
        };
        tokio::spawn(follower.run());
        ShapeHandle {
            snapshot,
            status,
            tx_log,
            login_command: self.login_command.clone(),
        }
    }
}

/// How a request ended, when it did not deliver a body.
enum Interruption {
    /// Retrying cannot help: the follower stops with this status.
    Stop(SyncStatus),
    /// The route does not exist on this proxy.
    NotFound,
    Retry(String),
}

struct Follower<T> {
    client: SyncClient,
    spec: ShapeSpec,
    /// Rows outside this task are dropped, for the client-side comments fallback.
    task_filter: Option<TaskId>,
    shape: Shape,
    rows: BTreeMap<String, T>,
    /// Rows changed since the last published snapshot.
    dirty: bool,
    pending_txids: Vec<u64>,
    pending_snapshots: Vec<SnapshotBounds>,
    /// Shared so the run loop can watch for every receiver going away while a request is in flight.
    snapshot_tx: Arc<watch::Sender<Arc<Snapshot<T>>>>,
    status_tx: watch::Sender<SyncStatus>,
    tx_log: Arc<Mutex<TxLog>>,
}

const RETRY_FIRST: Duration = Duration::from_millis(500);
const RETRY_MAX: Duration = Duration::from_secs(30);

impl<T: ShapeRow> Follower<T> {
    fn set_status(&self, status: SyncStatus) {
        self.status_tx.send_if_modified(|current| {
            let changed = *current != status;
            *current = status;
            changed
        });
    }

    async fn run(mut self) {
        let mut path = self.spec.path();
        let mut retry = RETRY_FIRST;
        let snapshot_tx = self.snapshot_tx.clone();
        loop {
            let outcome = tokio::select! {
                outcome = self.request(&path) => outcome,
                () = snapshot_tx.closed() => return,
            };
            let interruption = match outcome {
                Ok(()) => {
                    retry = RETRY_FIRST;
                    continue;
                }
                Err(interruption) => interruption,
            };
            match (interruption, &self.spec) {
                // shortcut: proxies deployed before the per-task comments route answer 404, so the
                // comments shape falls back to every visible comment, filtered here; remove once the
                // route is deployed everywhere the TUI runs.
                (Interruption::NotFound, ShapeSpec::TaskArtifactComments(task))
                    if self.task_filter.is_none() =>
                {
                    self.task_filter = Some(task.clone());
                    path = "v2/artifact-comments".to_owned();
                    self.shape.reset(None);
                }
                (Interruption::NotFound, _) => {
                    return self.set_status(SyncStatus::Failed(format!(
                        "the sync service has no route {path}"
                    )));
                }
                (Interruption::Stop(status), _) => return self.set_status(status),
                (Interruption::Retry(detail), _) => {
                    self.set_status(SyncStatus::Failed(detail));
                    tokio::select! {
                        () = tokio::time::sleep(retry) => {},
                        () = snapshot_tx.closed() => return,
                    }
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    }

    /// One round trip: catch-up while not up to date, a live long-poll after.
    async fn request(&mut self, path: &str) -> Result<(), Interruption> {
        let mut url = self
            .client
            .sync_origin
            .join(path)
            .map_err(|error| Interruption::Stop(SyncStatus::Failed(error.to_string())))?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("offset", &self.shape.offset);
            if let Some(handle) = &self.shape.handle {
                query.append_pair("handle", handle);
            }
            if self.shape.up_to_date {
                query.append_pair("live", "true");
                if let Some(cursor) = &self.shape.cursor {
                    query.append_pair("cursor", cursor);
                }
            }
        }
        let response = self
            .client
            .http
            .get(url)
            .bearer_auth(self.client.credential.bearer())
            .send()
            .await
            .map_err(|error| {
                Interruption::Retry(format!("could not reach the sync service: {error}"))
            })?;
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned)
        };
        let next_handle = header("electric-handle");
        match response.status().as_u16() {
            200 => {}
            204 => return Ok(()),
            409 => {
                self.restart(next_handle);
                return Ok(());
            }
            // The CLI session has no refresh token, so a rejected credential means signing in again (ADR-04).
            401 | 403 => return Err(Interruption::Stop(SyncStatus::SignedOut)),
            404 => return Err(Interruption::NotFound),
            status @ 400..=499 => {
                let body = response.text().await.unwrap_or_default();
                return Err(Interruption::Stop(SyncStatus::Failed(format!(
                    "{path} returned {status}: {body}"
                ))));
            }
            status => return Err(Interruption::Retry(format!("{path} returned {status}"))),
        }
        if let Some(schema) = header("electric-schema") {
            self.shape.schema = rows::parse_schema(&schema)
                .map_err(|error| Interruption::Stop(SyncStatus::Failed(error.to_string())))?;
        }
        let offset = header("electric-offset");
        let cursor = header("electric-cursor");
        let body = response.bytes().await.map_err(|error| {
            Interruption::Retry(format!("the sync response broke off: {error}"))
        })?;
        let messages: Vec<Value> = serde_json::from_slice(&body).map_err(|error| {
            Interruption::Retry(format!("could not decode a sync response: {error}"))
        })?;
        if let Some(handle) = next_handle.clone() {
            self.shape.handle = Some(handle);
        }
        if let Some(offset) = offset {
            self.shape.offset = offset;
        }
        if cursor.is_some() {
            self.shape.cursor = cursor;
        }
        self.apply(messages, next_handle)
            .map_err(Interruption::Stop)
    }

    fn restart(&mut self, next_handle: Option<String>) {
        self.shape.reset(next_handle);
        self.rows.clear();
        self.dirty = true;
        self.pending_txids.clear();
        self.pending_snapshots.clear();
        self.set_status(SyncStatus::Resyncing);
    }

    fn apply(
        &mut self,
        messages: Vec<Value>,
        next_handle: Option<String>,
    ) -> Result<(), SyncStatus> {
        let batch = self.shape.apply_messages(messages, next_handle.clone());
        if batch.must_refetch {
            self.restart(next_handle);
            return Ok(());
        }
        for key in &batch.removed {
            self.dirty |= self.rows.remove(key).is_some();
        }
        for key in &batch.changed {
            let Some(raw) = self.shape.row(key) else {
                continue;
            };
            let typed = rows::typed_row(&self.shape.schema, raw);
            let in_task = self.task_filter.as_ref().is_none_or(|task| {
                typed.get("task_id").and_then(Value::as_str) == Some(task.as_str())
            });
            if in_task {
                let row =
                    T::decode(&typed).map_err(|error| SyncStatus::Failed(error.to_string()))?;
                self.rows.insert(key.clone(), row);
                self.dirty = true;
            } else {
                self.dirty |= self.rows.remove(key).is_some();
            }
        }
        self.pending_txids.extend(batch.txids);
        self.pending_snapshots.extend(batch.snapshots);
        if batch.up_to_date {
            self.publish();
        }
        Ok(())
    }

    /// Publishes the rows at an `up-to-date`, the only point where a batch is whole.
    fn publish(&mut self) {
        let has_txids = !self.pending_txids.is_empty() || !self.pending_snapshots.is_empty();
        if self.dirty || has_txids {
            let applied_through = {
                let mut log = self.tx_log.lock().unwrap_or_else(PoisonError::into_inner);
                log.seen.extend(self.pending_txids.drain(..));
                log.snapshots.append(&mut self.pending_snapshots);
                log.seen.iter().max().copied().map(TxId)
            };
            let revision = self.snapshot_tx.borrow().revision + 1;
            self.snapshot_tx.send_replace(Arc::new(Snapshot {
                rows: self.rows.values().cloned().collect(),
                applied_through,
                revision,
            }));
            self.dirty = false;
        }
        self.set_status(SyncStatus::Live);
    }
}

/// `ohash` of a string, matching `artifacts.content_hash` for Postgres-stored content.
///
/// ohash 2.x serializes a string as `'` + content + `'`, then hashes it with sha256 and
/// encodes it as base64url without padding.
pub fn ohash_string(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"'");
    hasher.update(content.as_bytes());
    hasher.update(b"'");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Mutex;

    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    #[test]
    fn ohash_matches_the_api_hash_of_a_string() {
        // Given ohash 2.0.12 `hash()` run with bun on the same strings: the stored content_hash format
        assert_eq!(
            ohash_string("x"),
            "R1W9GwF3H_q9iPdrLGikfGiuP5SqsOuFpf_R9HeA4kk"
        );
        assert_eq!(
            ohash_string(""),
            "b0nNvYDhuV1eZCfhUB_CF3kNruhwVfpbTnEGQoi93t4"
        );
        assert_eq!(
            ohash_string("na\u{ef}ve 'quoted' \u{65e5}\u{672c} \u{1D11E}\n"),
            "s5AiWQXfttFEiGc6Us3u2rljQYMsSA5rZPLIMHu8C6s"
        );
    }

    const SCHEMA: &str = r#"{"id":{"type":"uuid","pk_index":0},"task_id":{"type":"uuid"},"artifact_id":{"type":"uuid"},"content_text":{"type":"text"},"kind":{"type":"text"},"content_json":{"type":"jsonb"},"anchor_json":{"type":"jsonb"},"is_resolved":{"type":"bool"},"is_deleted":{"type":"bool"},"created_at":{"type":"int8"}}"#;

    fn comment(id: &str, task: &str, text: &str) -> Value {
        json!({"key": format!("\"public\".\"artifact_comments\"/\"{id}\""), "headers": {"operation": "insert"},
            "value": {"id": id, "task_id": task, "artifact_id": "a1", "content_text": text, "kind": "comment",
                "content_json": null, "anchor_json": null, "is_resolved": "false", "is_deleted": "false", "created_at": "1"}})
    }

    fn up_to_date() -> Value {
        json!({"headers": {"control": "up-to-date"}})
    }

    /// One scripted reply: status, extra headers, body.
    type Reply = (u16, Vec<(&'static str, String)>, String);

    /// A minimal HTTP/1.1 server that answers requests in order from `replies`, then holds
    /// every further request open like an idle Electric long-poll. Returns the origin and the
    /// request targets it saw.
    async fn scripted_server(replies: Vec<Reply>) -> (Url, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            let mut replies = replies.into_iter();
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut buffer = [0_u8; 4096];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    let read = socket.read(&mut buffer).await.unwrap();
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..read]);
                }
                let target = String::from_utf8_lossy(&request)
                    .split(' ')
                    .nth(1)
                    .unwrap_or_default()
                    .to_owned();
                log.lock().unwrap().push(target);
                let Some((status, headers, body)) = replies.next() else {
                    // Hold the long-poll open; the socket lives as long as the task.
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(3600)).await;
                        drop(socket);
                    });
                    continue;
                };
                let mut head = format!(
                    "HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n",
                    body.len()
                );
                for (name, value) in headers {
                    head.push_str(&format!("{name}: {value}\r\n"));
                }
                socket
                    .write_all(format!("{head}\r\n{body}").as_bytes())
                    .await
                    .unwrap();
            }
        });
        (origin, seen)
    }

    fn electric_headers(handle: &str, offset: &str) -> Vec<(&'static str, String)> {
        vec![
            ("electric-handle", handle.to_owned()),
            ("electric-offset", offset.to_owned()),
            ("electric-schema", SCHEMA.to_owned()),
        ]
    }

    fn client(origin: Url) -> SyncClient {
        let environment = Environment {
            name: "local".into(),
            api_origin: origin.clone(),
            sync_origin: origin,
            home: PathBuf::new(),
        };
        SyncClient::new(environment, Credential("test-session".into())).unwrap()
    }

    async fn next_snapshot(
        rx: &mut watch::Receiver<Arc<Snapshot<Comment>>>,
    ) -> Arc<Snapshot<Comment>> {
        tokio::time::timeout(Duration::from_secs(5), rx.changed())
            .await
            .unwrap()
            .unwrap();
        rx.borrow_and_update().clone()
    }

    #[tokio::test]
    async fn a_snapshot_publishes_only_at_up_to_date_and_a_live_txid_confirms_a_write() {
        // Given a catch-up split over two responses, the second carrying up-to-date,
        // then a live response carrying a partial update with txid 77
        let (origin, seen) = scripted_server(vec![
            (200, electric_headers("h1", "0_0"), json!([comment("c1", "t1", "first")]).to_string()),
            (200, electric_headers("h1", "1_0"), json!([comment("c2", "t1", "second"), up_to_date()]).to_string()),
            (
                200,
                electric_headers("h1", "2_0"),
                json!([{"key": "\"public\".\"artifact_comments\"/\"c1\"", "headers": {"operation": "update", "txids": [77]},
                    "value": {"id": "c1", "content_text": "edited"}}, up_to_date()])
                .to_string(),
            ),
        ])
        .await;
        let handle = client(origin).comments("t1".into());
        let mut rx = handle.snapshot();

        // Then the first published snapshot already holds both rows, never just the first
        let first = next_snapshot(&mut rx).await;
        assert_eq!(
            first
                .rows
                .iter()
                .map(|c| c.content_text.as_str())
                .collect::<Vec<_>>(),
            ["first", "second"]
        );
        assert_eq!(*handle.status().borrow(), SyncStatus::Live);

        // Then the partial update keeps the other columns and confirms txid 77
        handle
            .await_txid(TxId(77), Duration::from_secs(5))
            .await
            .unwrap();
        let second = rx.borrow().clone();
        assert_eq!(second.applied_through, Some(TxId(77)));
        let edited = second.rows.iter().find(|c| c.id == "c1").unwrap();
        assert_eq!(
            (edited.content_text.as_str(), edited.artifact_id.as_str()),
            ("edited", "a1")
        );
        let error = handle
            .await_txid(TxId(78), Duration::from_millis(50))
            .await
            .unwrap_err();
        assert!(matches!(error, Error::TxIdTimeout(_)));

        // And the live request echoes the handle and offset
        let requests = seen.lock().unwrap().clone();
        assert!(
            requests[0].starts_with("/v2/tasks/t1/artifact-comments?offset=-1"),
            "{requests:?}"
        );
        assert!(
            requests[2].contains("offset=1_0")
                && requests[2].contains("handle=h1")
                && requests[2].contains("live=true")
        );
    }

    #[tokio::test]
    async fn a_409_refetches_from_scratch_and_replaces_the_rows() {
        // Given a synced shape, when the live request gets 409 with a new handle, then the client restarts at
        // offset -1 on that handle and the next snapshot holds only the refetched rows
        let (origin, seen) = scripted_server(vec![
            (
                200,
                electric_headers("old", "1_0"),
                json!([comment("c1", "t1", "gone"), up_to_date()]).to_string(),
            ),
            (
                409,
                vec![("electric-handle", "new".into())],
                json!([{"headers": {"control": "must-refetch"}}]).to_string(),
            ),
            (
                200,
                electric_headers("new", "0_0"),
                json!([comment("c2", "t1", "fresh"), up_to_date()]).to_string(),
            ),
        ])
        .await;
        let handle = client(origin).comments("t1".into());
        let mut rx = handle.snapshot();
        assert_eq!(next_snapshot(&mut rx).await.rows[0].content_text, "gone");
        let after = next_snapshot(&mut rx).await;
        assert_eq!(
            after.rows.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["c2"]
        );
        let requests = seen.lock().unwrap().clone();
        assert!(
            requests[2].contains("offset=-1") && requests[2].contains("handle=new"),
            "{requests:?}"
        );
    }

    #[tokio::test]
    async fn a_rejected_credential_reads_as_signed_out_and_await_names_the_login() {
        let (origin, _) = scripted_server(vec![(401, vec![], String::new())]).await;
        let handle = client(origin).comments("t1".into());
        let mut status = handle.status();
        tokio::time::timeout(
            Duration::from_secs(5),
            status.wait_for(|s| *s == SyncStatus::SignedOut),
        )
        .await
        .unwrap()
        .unwrap();
        let error = handle
            .await_txid(TxId(1), Duration::from_secs(5))
            .await
            .unwrap_err();
        assert!(
            error.to_string().contains("openlayer --local login"),
            "{error}"
        );
    }

    #[tokio::test]
    async fn a_proxy_without_the_task_comments_route_falls_back_to_all_comments_filtered_by_task() {
        // Given a proxy that answers 404 for the per-task route, then the client reads /v2/artifact-comments
        // and keeps only the task's rows
        let (origin, seen) = scripted_server(vec![
            (404, vec![], String::new()),
            (
                200,
                electric_headers("h", "0_0"),
                json!([
                    comment("c1", "t1", "mine"),
                    comment("c9", "other", "theirs"),
                    up_to_date()
                ])
                .to_string(),
            ),
        ])
        .await;
        let handle = client(origin).comments("t1".into());
        let mut rx = handle.snapshot();
        let snapshot = next_snapshot(&mut rx).await;
        assert_eq!(
            snapshot
                .rows
                .iter()
                .map(|c| c.id.as_str())
                .collect::<Vec<_>>(),
            ["c1"]
        );
        assert!(seen.lock().unwrap()[1].starts_with("/v2/artifact-comments?offset=-1"));
    }
}
