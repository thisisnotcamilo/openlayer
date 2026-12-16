use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use super::*;
use crate::domain::{ArtifactBody, ArtifactKind, SessionStatus};
use crate::environment::{Credential, Environment};

const SESSION: &str = "019b1c2d-0000-7000-8000-000000000001";
const TASK: &str = "019b1c2d-0000-7000-8000-0000000000aa";
const WAIT: Duration = Duration::from_secs(5);

struct Reply {
    status: u16,
    headers: Vec<(&'static str, String)>,
    body: String,
}

#[derive(Default)]
struct Routes {
    replies: HashMap<String, VecDeque<Reply>>,
    /// Every request path, in arrival order.
    seen: Vec<String>,
    /// Requests held open because no reply is queued for their path yet.
    waiting: usize,
    offset: u64,
}

/// An HTTP/1.1 server for the API and the sync proxy at once. Each request takes the next reply
/// queued for its path; with none queued it is held open like an idle long-poll until a test
/// queues one or the client hangs up. Shapes are polled concurrently, so replies are per path,
/// not in one global order.
#[derive(Clone)]
struct MockServer {
    origin: Url,
    routes: Arc<Mutex<Routes>>,
}

impl MockServer {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let routes = Arc::new(Mutex::new(Routes::default()));
        let shared = routes.clone();
        tokio::spawn(async move {
            loop {
                let (socket, _) = listener.accept().await.unwrap();
                tokio::spawn(answer(socket, shared.clone()));
            }
        });
        Self { origin, routes }
    }

    fn queue(&self, path: &str, reply: Reply) {
        self.routes
            .lock()
            .unwrap()
            .replies
            .entry(path.to_owned())
            .or_default()
            .push_back(reply);
    }

    /// One Electric response ending in `up-to-date`, so the follower publishes it.
    fn shape(&self, path: &str, mut messages: Vec<Value>) {
        messages.push(json!({"headers": {"control": "up-to-date"}}));
        let offset = {
            let mut routes = self.routes.lock().unwrap();
            routes.offset += 1;
            routes.offset
        };
        self.queue(
            path,
            Reply {
                status: 200,
                headers: vec![
                    ("electric-handle", "h".to_owned()),
                    ("electric-offset", format!("{offset}_0")),
                ],
                body: Value::Array(messages).to_string(),
            },
        );
    }

    fn api(&self, procedure: &str, status: u16, body: Value) {
        self.queue(
            &format!("/rpc/api/v1/{procedure}"),
            Reply {
                status,
                headers: vec![("content-type", "application/json".to_owned())],
                body: body.to_string(),
            },
        );
    }

    fn seen(&self) -> Vec<String> {
        self.routes.lock().unwrap().seen.clone()
    }

    fn waiting(&self) -> usize {
        self.routes.lock().unwrap().waiting
    }

    async fn until_waiting(&self, count: usize) {
        tokio::time::timeout(WAIT, async {
            while self.waiting() != count {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("waiting {} of {count}: {:?}", self.waiting(), self.seen()));
    }

    fn client(&self) -> SessionsClient {
        let environment = Environment {
            name: "local".into(),
            api_origin: self.origin.clone(),
            sync_origin: self.origin.clone(),
            home: std::path::PathBuf::new(),
        };
        let credential = Credential("test-session".into());
        SessionsClient::new(
            SyncClient::new(environment.clone(), credential.clone()).unwrap(),
            ApiClient::new(environment, credential).unwrap(),
        )
    }
}

async fn answer(mut socket: tokio::net::TcpStream, routes: Arc<Mutex<Routes>>) {
    let mut request = Vec::new();
    let mut buffer = [0_u8; 4096];
    let head_end = loop {
        let Ok(read @ 1..) = socket.read(&mut buffer).await else {
            return;
        };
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
                .map(|value| value.trim().parse().unwrap())
        })
        .unwrap_or(0);
    while request.len() < head_end + length {
        let Ok(read @ 1..) = socket.read(&mut buffer).await else {
            return;
        };
        request.extend_from_slice(&buffer[..read]);
    }
    let target = head.split(' ').nth(1).unwrap_or_default();
    let path = target.split('?').next().unwrap_or_default().to_owned();
    routes.lock().unwrap().seen.push(path.clone());
    let mut held = false;
    let reply = loop {
        {
            let mut routes = routes.lock().unwrap();
            if let Some(reply) = routes.replies.get_mut(&path).and_then(VecDeque::pop_front) {
                routes.waiting -= usize::from(held);
                break reply;
            }
            if !held {
                held = true;
                routes.waiting += 1;
            }
        }
        tokio::select! {
            () = tokio::time::sleep(Duration::from_millis(5)) => {},
            // The client sends nothing more on this connection, so a read ends only at hang-up.
            _ = socket.read(&mut buffer) => {
                routes.lock().unwrap().waiting -= 1;
                return;
            }
        }
    };
    let mut response = format!(
        "HTTP/1.1 {} X\r\ncontent-length: {}\r\nconnection: close\r\n",
        reply.status,
        reply.body.len()
    );
    for (name, value) in reply.headers {
        response.push_str(&format!("{name}: {value}\r\n"));
    }
    response.push_str("\r\n");
    response.push_str(&reply.body);
    let _ = socket.write_all(response.as_bytes()).await;
}

fn events_path() -> String {
    format!("/v2/sessions/{SESSION}/events")
}

fn queued_path() -> String {
    format!("/v2/sessions/{SESSION}/queued-messages")
}

fn approvals_path() -> String {
    format!("/v2/sessions/{SESSION}/approvals")
}

fn sessions_path() -> String {
    format!("/v2/tasks/{TASK}/sessions")
}

fn insert(table: &str, txid: Option<u64>, value: Value) -> Value {
    let id = value["id"].as_str().unwrap().to_owned();
    let mut headers = json!({"operation": "insert"});
    if let Some(txid) = txid {
        headers["txids"] = json!([txid]);
    }
    json!({"key": format!("\"public\".\"{table}\"/\"{id}\""), "headers": headers, "value": value})
}

fn user_event(id: &str, text: &str, created_at: i64, txid: Option<u64>) -> Value {
    insert(
        "conversation_events",
        txid,
        json!({"id": id, "session_id": SESSION, "event_type": "message", "role": "user",
            "content": text, "created_at": created_at}),
    )
}

fn queued_message(id: &str, text: &str, txid: Option<u64>) -> Value {
    insert(
        "queued_messages",
        txid,
        json!({"id": id, "session_id": SESSION, "content": text, "status": "pending",
            "created_at": 5}),
    )
}

fn session_row(status: &str) -> Value {
    insert(
        "sessions",
        None,
        json!({"id": SESSION, "task_id": TASK, "coding_agent": "claude", "status": status,
            "created_at": 1, "archived": false, "created_by": "u1", "resource_owner_user_id": "u1"}),
    )
}

/// The shell's artifacts snapshot for the task, holding task.md.
fn task_artifacts() -> watch::Receiver<Arc<Snapshot<Artifact>>> {
    let (_, artifacts) = watch::channel(Arc::new(Snapshot {
        rows: vec![Artifact {
            id: "a1".into(),
            task_id: Some(TASK.into()),
            file_name: "task.md".into(),
            kind: ArtifactKind::Markdown,
            body: ArtifactBody::Inline("Fix it".into()),
            content_hash: String::new(),
            last_updated_at_ms: 1,
            is_deleted: false,
        }],
        applied_through: None,
        revision: 1,
    }));
    artifacts
}

async fn until(
    rx: &mut watch::Receiver<Arc<Transcript>>,
    ready: impl FnMut(&Arc<Transcript>) -> bool,
) -> Arc<Transcript> {
    tokio::time::timeout(WAIT, rx.wait_for(ready))
        .await
        .expect("the transcript never reached the expected state")
        .unwrap()
        .clone()
}

fn user_texts(transcript: &Transcript) -> Vec<&str> {
    transcript
        .items
        .iter()
        .filter_map(|item| match item {
            TranscriptItem::User { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

/// A followed session whose three per-session shapes have synced empty.
async fn followed_empty(server: &MockServer) -> SessionFollow {
    for path in [events_path(), queued_path(), approvals_path()] {
        server.shape(&path, Vec::new());
    }
    let artifacts = task_artifacts();
    let follow = server.client().follow(SESSION.into(), None, artifacts);
    // Three live long-polls, and the sessions shape's first request with no reply.
    server.until_waiting(4).await;
    follow
}

#[tokio::test]
async fn the_transcript_republishes_when_any_followed_shape_changes() {
    // Given a session with one saved user event and the task's artifacts
    let server = MockServer::start().await;
    server.shape(&events_path(), vec![user_event("e1", "hello", 10, None)]);
    server.shape(&queued_path(), Vec::new());
    server.shape(&approvals_path(), Vec::new());
    server.shape(&sessions_path(), vec![session_row("running")]);
    let artifacts = task_artifacts();
    let follow = server.client().follow(SESSION.into(), None, artifacts);
    let mut rx = follow.transcript();

    // Then the transcript holds the event, and the status from the task's sessions shape,
    // which the follow found through the artifacts' task id
    let first = until(&mut rx, |t| t.status.is_some() && !t.items.is_empty()).await;
    assert_eq!(user_texts(&first), ["hello"]);
    assert_eq!(first.status, Some(SessionStatus::Running));
    let mut status = follow.status();
    tokio::time::timeout(WAIT, status.wait_for(|s| *s == SyncStatus::Live))
        .await
        .unwrap()
        .unwrap();

    // When a second event arrives live on the events shape
    server.shape(&events_path(), vec![user_event("e2", "again", 20, None)]);
    // Then the transcript is republished with both, under a higher revision
    let second = until(&mut rx, |t| t.items.len() == 2).await;
    assert_eq!(user_texts(&second), ["hello", "again"]);
    assert!(second.revision > first.revision);

    // When a message is queued on the queued-messages shape, then it shows as queued
    server.shape(&queued_path(), vec![queued_message("q1", "later", None)]);
    let third = until(&mut rx, |t| !t.queued.is_empty()).await;
    assert_eq!(third.queued[0].content, "later");
    assert!(third.revision > second.revision);

    // When the session row changes status, then the transcript follows it
    server.shape(&sessions_path(), vec![session_row("ready_for_input")]);
    let fourth = until(&mut rx, |t| t.status == Some(SessionStatus::ReadyForInput)).await;
    assert_eq!(user_texts(&fourth), ["hello", "again"]);
}

#[tokio::test]
async fn a_continued_send_waits_for_its_txid_on_the_events_shape() {
    // Given a followed session, and the API answering the send with `continued` at txid 41
    let server = MockServer::start().await;
    let follow = followed_empty(&server).await;
    server.api(
        "sessions/v2/continue",
        200,
        json!({"kind": "continued", "transactionId": "41"}),
    );
    let sending = tokio::spawn({
        let follow = follow.clone();
        async move { follow.send("go on", ContinueIntent::Send).await }
    });

    // When txid 41 shows up only on the queued-messages shape, then the send still waits
    server.shape(
        &queued_path(),
        vec![queued_message("q1", "other", Some(41))],
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!sending.is_finished());

    // When it arrives on the events shape, then the send returns Continued
    server.shape(
        &events_path(),
        vec![user_event("e1", "go on", 10, Some(41))],
    );
    let sent = tokio::time::timeout(WAIT, sending).await.unwrap().unwrap();
    assert_eq!(sent.unwrap(), Sent::Continued);
}

#[tokio::test]
async fn a_queued_send_waits_for_its_txid_on_the_queued_messages_shape() {
    // Given a followed session, and the API answering the send with `queued` at txid 42
    let server = MockServer::start().await;
    let follow = followed_empty(&server).await;
    server.api(
        "sessions/v2/continue",
        200,
        json!({"kind": "queued", "transactionId": "42"}),
    );
    let sending = tokio::spawn({
        let follow = follow.clone();
        async move { follow.send("after this", ContinueIntent::Queue).await }
    });

    // When txid 42 shows up only on the events shape, then the send still waits
    server.shape(
        &events_path(),
        vec![user_event("e9", "other", 10, Some(42))],
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!sending.is_finished());

    // When it arrives on the queued-messages shape, then the send returns Queued
    server.shape(
        &queued_path(),
        vec![queued_message("q1", "after this", Some(42))],
    );
    let sent = tokio::time::timeout(WAIT, sending).await.unwrap().unwrap();
    assert_eq!(sent.unwrap(), Sent::Queued);
}

#[tokio::test]
async fn a_rejected_send_returns_at_once_without_waiting_for_a_shape() {
    // Given shapes that never answer, and the API rejecting the send
    let server = MockServer::start().await;
    server.api(
        "sessions/v2/continue",
        200,
        json!({"kind": "rejected", "reason": "forbidden"}),
    );
    let artifacts = task_artifacts();
    let follow = server.client().follow(SESSION.into(), None, artifacts);

    // Then the send returns the reason well before any confirmation could time out
    let sent = tokio::time::timeout(
        Duration::from_secs(2),
        follow.send("hi", ContinueIntent::Send),
    )
    .await
    .expect("a rejected send waited for a txid");
    assert_eq!(sent.unwrap(), Sent::Rejected("forbidden".into()));
}

#[tokio::test]
async fn following_stops_when_the_handle_and_every_receiver_are_dropped() {
    // Given a followed session with live text, its four shapes and the stream all long-polling
    let server = MockServer::start().await;
    for path in [
        events_path(),
        queued_path(),
        approvals_path(),
        sessions_path(),
    ] {
        server.shape(&path, Vec::new());
    }
    server.api("durableStreams/sessions/getOrHydrate", 500, json!({}));
    let artifacts = task_artifacts();
    let follow = server.client().follow(SESSION.into(), None, artifacts);
    follow.follow_live_text();
    server.until_waiting(5).await;
    assert!(
        server
            .seen()
            .contains(&format!("/streams/sessions/{SESSION}"))
    );

    // When the handle is dropped but a transcript receiver is kept, then following goes on
    let transcript = follow.transcript();
    drop(follow);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(server.waiting(), 5);

    // When the last receiver is dropped too, then every request is hung up and none follows
    drop(transcript);
    server.until_waiting(0).await;
    let requests = server.seen().len();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(server.seen().len(), requests);
}

#[tokio::test]
async fn live_text_waits_until_the_session_shapes_are_up_to_date_then_reaches_the_transcript() {
    // Given a followed session whose events shape has not answered yet
    let server = MockServer::start().await;
    server.shape(&queued_path(), Vec::new());
    server.shape(&approvals_path(), Vec::new());
    server.shape(&sessions_path(), vec![session_row("running")]);
    let follow = server
        .client()
        .follow(SESSION.into(), None, task_artifacts());
    let mut rx = follow.transcript();
    let hydration = |seen: &[String]| seen.iter().any(|path| path.contains("getOrHydrate"));

    // When the shell asks for live text, then no hydration is requested while the shape loads
    follow.follow_live_text();
    server.until_waiting(4).await;
    assert!(!hydration(&server.seen()), "{:?}", server.seen());

    // When the events shape syncs and the stream holds a text delta
    server.api("durableStreams/sessions/getOrHydrate", 200, json!({}));
    let delta = |kind: &str, key: &str, content: Option<&str>| {
        let mut value = json!({"id": key, "session_id": SESSION, "message_seq": 0, "timestamp": 1,
            "type": kind, "block_seq": 0, "conversation_event_id": "live1"});
        if let Some(content) = content {
            value["content"] = json!(content);
            value["delta_seq"] = json!(0);
        }
        json!({"type": kind, "key": key, "value": value,
            "headers": {"operation": "insert", "timestamp": "2026-12-15T16:10:39.000Z"}})
    };
    server.queue(
        &format!("/streams/sessions/{SESSION}"),
        Reply {
            status: 200,
            headers: vec![
                ("stream-next-offset", "0_10".to_owned()),
                ("stream-closed", "true".to_owned()),
            ],
            body: json!([
                delta("text_block_start", "k1", None),
                delta("text_delta", "k2", Some("Hi"))
            ])
            .to_string(),
        },
    );
    server.shape(&events_path(), Vec::new());

    // Then the reader starts with its hydration, and the text shows in the transcript as live
    let live = until(&mut rx, |t| {
        t.items.iter().any(|item| {
            matches!(item, TranscriptItem::Assistant { text, live: true, .. } if text == "Hi")
        })
    })
    .await;
    assert!(hydration(&server.seen()), "{:?}", server.seen());
    assert!(live.live_received_at.is_some());
}
