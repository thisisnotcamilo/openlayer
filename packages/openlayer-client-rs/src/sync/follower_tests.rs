use std::fmt::Write as _;
use std::sync::{Arc, Mutex};

use serde_json::{Map, Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use super::*;
use crate::auth::SavedSession;
use crate::domain::{Session, SessionHost, Task, TaskId};

const SCHEMA: &str = r#"{"id":{"type":"uuid","pk_index":0},"name":{"type":"text"},"archived":{"type":"bool"},"is_draft":{"type":"bool"},"resource_owner_user_id":{"type":"text"},"created_at":{"type":"int8"},"updated_at":{"type":"int8"}}"#;

fn id(n: u32) -> String {
    format!("01a27114-cad0-7903-89d0-{n:012}")
}

fn key(n: u32) -> String {
    format!("\"public\".\"tasks\"/\"{}\"", id(n))
}

fn task(n: u32, name: &str) -> Value {
    json!({"key": key(n), "headers": {"operation": "insert", "relation": ["public", "tasks"]},
        "value": {"id": id(n), "name": name, "archived": "f", "is_draft": "false",
            "resource_owner_user_id": "u1", "created_at": "1", "updated_at": "2"}})
}

fn up_to_date() -> Value {
    json!({"headers": {"control": "up-to-date"}})
}

fn body(messages: &[Value]) -> Vec<Part> {
    vec![Part::Bytes(Value::Array(messages.to_vec()).to_string())]
}

enum Part {
    Bytes(String),
    /// The server holds the rest of the body until the test releases it.
    Wait(oneshot::Receiver<()>),
}

struct Reply {
    status: u16,
    headers: Vec<(&'static str, String)>,
    parts: Vec<Part>,
}

fn ok(handle: &str, offset: &str, parts: Vec<Part>) -> Reply {
    Reply {
        status: 200,
        headers: vec![
            ("electric-handle", handle.to_owned()),
            ("electric-offset", offset.to_owned()),
            ("electric-schema", SCHEMA.to_owned()),
        ],
        parts,
    }
}

fn status(status: u16) -> Reply {
    Reply {
        status,
        headers: Vec::new(),
        parts: Vec::new(),
    }
}

/// A minimal HTTP/1.1 server that answers requests in order from `replies`, then holds every
/// further request open like an idle Electric long-poll. Records each request's head.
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
            log.lock()
                .unwrap()
                .push(String::from_utf8_lossy(&request).into_owned());
            let Some(reply) = replies.next() else {
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(3600)).await;
                    drop(socket);
                });
                continue;
            };
            let length: usize = reply
                .parts
                .iter()
                .map(|part| match part {
                    Part::Bytes(bytes) => bytes.len(),
                    Part::Wait(_) => 0,
                })
                .sum();
            let mut head = format!(
                "HTTP/1.1 {} X\r\ncontent-length: {length}\r\nconnection: close\r\n",
                reply.status
            );
            for (name, value) in reply.headers {
                let _ = write!(head, "{name}: {value}\r\n");
            }
            head.push_str("\r\n");
            socket.write_all(head.as_bytes()).await.unwrap();
            for part in reply.parts {
                match part {
                    Part::Bytes(bytes) => socket.write_all(bytes.as_bytes()).await.unwrap(),
                    Part::Wait(release) => {
                        socket.flush().await.unwrap();
                        let _ = release.await;
                    }
                }
            }
        }
    });
    (origin, seen)
}

fn credential(epoch: u32, session: &str) -> Credential {
    Credential {
        saved: SavedSession {
            session: session.into(),
            expires_at_ms: None,
            idle_expires_at_ms: None,
        },
        epoch: Epoch(epoch),
    }
}

/// What the follower sent, readable in assertions.
#[derive(Debug)]
enum Seen {
    Delta(Delta),
    State(SyncState),
    AuthRejected(Epoch),
}

struct Harness {
    inbox: mpsc::Receiver<Input>,
    credential: watch::Sender<Option<Credential>>,
    requests: Arc<Mutex<Vec<String>>>,
    follower: JoinHandle<Infallible>,
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.follower.abort();
    }
}

async fn start_as<R: ShapeRow>(
    route: Route,
    replies: Vec<Reply>,
    wrap: fn(Vec<R>) -> Rows,
) -> Harness {
    let (origin, requests) = scripted_server(replies).await;
    let (out, inbox) = mpsc::channel(64);
    let (credential, receiver) = watch::channel(Some(credential(1, "first-session")));
    let ctx = FollowerCtx {
        http: reqwest::Client::new(),
        sync_origin: origin,
        credential: receiver,
        out,
    };
    let follower = tokio::spawn(follow::<R>(route, SubId(7), ctx, wrap));
    Harness {
        inbox,
        credential,
        requests,
        follower,
    }
}

async fn start(replies: Vec<Reply>) -> Harness {
    start_as::<Task>(Route::Tasks, replies, Rows::Tasks).await
}

impl Harness {
    async fn next(&mut self) -> Seen {
        let input = tokio::time::timeout(Duration::from_secs(10), self.inbox.recv())
            .await
            .expect("the follower sent something in time")
            .expect("the follower holds its sender");
        match input.0 {
            InputKind::Shape { sub, delta } => {
                assert_eq!(sub, SubId(7));
                Seen::Delta(delta)
            }
            InputKind::ShapeState { sub, state } => {
                assert_eq!(sub, SubId(7));
                Seen::State(state)
            }
            InputKind::AuthRejected { epoch } => Seen::AuthRejected(epoch),
            _ => panic!("a follower sends only shape inputs"),
        }
    }

    async fn state(&mut self) -> SyncState {
        match self.next().await {
            Seen::State(state) => state,
            other => panic!("expected a state, got {other:?}"),
        }
    }

    async fn delta(&mut self) -> Delta {
        match self.next().await {
            Seen::Delta(delta) => delta,
            other => panic!("expected a delta, got {other:?}"),
        }
    }

    async fn until_state(&mut self, wanted: impl Fn(&SyncState) -> bool) -> SyncState {
        loop {
            if let Seen::State(state) = self.next().await
                && wanted(&state)
            {
                return state;
            }
        }
    }

    /// The next delta, skipping state reports.
    async fn next_delta(&mut self) -> Delta {
        loop {
            if let Seen::Delta(delta) = self.next().await {
                return delta;
            }
        }
    }

    fn request(&self, index: usize) -> String {
        self.requests.lock().unwrap()[index].clone()
    }

    fn request_count(&self) -> usize {
        self.requests.lock().unwrap().len()
    }
}

fn tasks(delta: &Delta) -> Vec<(String, String)> {
    let Rows::Tasks(rows) = &delta.upserts else {
        panic!("a tasks route carries task rows");
    };
    let mut rows: Vec<_> = rows
        .iter()
        .map(|t| (t.id.as_str().to_owned(), t.name.clone()))
        .collect();
    rows.sort();
    rows
}

fn named(n: u32, name: &str) -> (String, String) {
    (id(n), name.to_owned())
}

#[tokio::test]
async fn a_first_load_streams_partial_then_up_to_date_and_a_live_txid_arrives_in_its_delta() {
    // Given a catch-up split over two responses, the second ending in snapshot-end and
    // up-to-date, then a live response carrying a partial update with txid 77
    let mut h = start(vec![
        ok("h1", "0_0", body(&[task(1, "first")])),
        ok(
            "h1",
            "1_0",
            body(&[
                task(2, "second"),
                json!({"headers": {"control": "snapshot-end", "xmin": "70", "xmax": "75", "xip_list": ["72"]}}),
                up_to_date(),
            ]),
        ),
        ok(
            "h1",
            "2_0",
            body(&[
                json!({"key": key(1), "headers": {"operation": "update", "txids": [77]},
                    "value": {"id": id(1), "name": "edited"}}),
                up_to_date(),
            ]),
        ),
    ])
    .await;

    // Then the first response draws as a partial load before the snapshot ends
    assert_eq!(h.state().await, SyncState::Connecting);
    assert_eq!(h.state().await, SyncState::Loading { rows: 0 });
    let partial = h.delta().await;
    assert_eq!(partial.kind, DeltaKind::Partial);
    assert_eq!(tasks(&partial), [named(1, "first")]);
    assert_eq!(h.state().await, SyncState::Loading { rows: 1 });

    // Then the snapshot ends in one up-to-date delta carrying its visibility
    let snapshot = h.delta().await;
    assert_eq!(snapshot.kind, DeltaKind::UpToDate);
    assert_eq!(tasks(&snapshot), [named(2, "second")]);
    let bounds = snapshot.bounds.expect("snapshot-end bounds ride the delta");
    assert_eq!((bounds.xmin, bounds.xmax), (70, 75));
    assert!(bounds.contains(71) && !bounds.contains(72));
    assert_eq!(h.state().await, SyncState::Live);

    // Then the partial update keeps the other columns and confirms txid 77
    let live = h.delta().await;
    assert_eq!(live.kind, DeltaKind::UpToDate);
    assert_eq!(live.txids, [TxId(77)]);
    let Rows::Tasks(rows) = &live.upserts else {
        panic!("task rows");
    };
    assert_eq!(
        (
            rows[0].name.as_str(),
            rows[0].resource_owner_user_id.as_str()
        ),
        ("edited", "u1")
    );

    // And the requests walk the log, then go live on the handle, gzip and bearer on each
    let first = h.request(0);
    assert!(first.starts_with("GET /v2/tasks?offset=-1 "), "{first}");
    assert!(first.contains("accept-encoding: gzip"), "{first}");
    assert!(
        first.contains("authorization: Bearer first-session"),
        "{first}"
    );
    assert!(
        h.request(1)
            .starts_with("GET /v2/tasks?offset=0_0&handle=h1 ")
    );
    assert!(
        h.request(2)
            .starts_with("GET /v2/tasks?offset=1_0&handle=h1&live=true ")
    );
}

#[tokio::test]
async fn a_409_holds_the_refetch_until_up_to_date_and_replaces_the_rows_once() {
    // Given a live shape, when the live request gets 409 with a new handle, and the refetch
    // spans two responses, then one Replace delta holds only the refetched rows
    let mut h = start(vec![
        ok("old", "1_0", body(&[task(1, "gone"), up_to_date()])),
        Reply {
            status: 409,
            headers: vec![("electric-handle", "new".into())],
            parts: body(&[json!({"headers": {"control": "must-refetch"}})]),
        },
        ok("new", "0_0", body(&[task(2, "fresh")])),
        ok("new", "1_0", body(&[task(3, "fresher"), up_to_date()])),
    ])
    .await;
    assert_eq!(tasks(&h.next_delta().await), [named(1, "gone")]);
    assert_eq!(h.state().await, SyncState::Live);
    assert_eq!(h.state().await, SyncState::Resyncing);

    let replace = h.delta().await;
    assert_eq!(replace.kind, DeltaKind::Replace);
    assert_eq!(tasks(&replace), [named(2, "fresh"), named(3, "fresher")]);
    assert_eq!(h.state().await, SyncState::Live);
    assert!(
        h.request(2)
            .starts_with("GET /v2/tasks?offset=-1&handle=new ")
    );
}

#[tokio::test]
async fn a_must_refetch_in_a_body_drops_the_rest_and_refetches_on_the_bodys_handle() {
    let mut h = start(vec![
        ok("h1", "1_0", body(&[task(1, "old"), up_to_date()])),
        ok(
            "h2",
            "9_9",
            body(&[
                json!({"headers": {"control": "must-refetch"}}),
                task(9, "stale"),
            ]),
        ),
        ok("h2", "0_0", body(&[task(2, "new"), up_to_date()])),
    ])
    .await;
    assert_eq!(tasks(&h.next_delta().await), [named(1, "old")]);
    assert_eq!(h.state().await, SyncState::Live);
    assert_eq!(h.state().await, SyncState::Resyncing);
    let replace = h.delta().await;
    assert_eq!(
        (replace.kind, tasks(&replace)),
        (DeltaKind::Replace, vec![named(2, "new")])
    );
    assert!(
        h.request(2)
            .starts_with("GET /v2/tasks?offset=-1&handle=h2 ")
    );
}

#[tokio::test]
async fn a_401_parks_until_a_newer_credential_then_resumes_from_the_same_offset() {
    // Given a live shape whose next request is refused
    let mut h = start(vec![
        ok("h1", "4_2", body(&[task(1, "first"), up_to_date()])),
        status(401),
        ok("h1", "5_0", body(&[task(2, "after sign-in"), up_to_date()])),
    ])
    .await;
    assert_eq!(tasks(&h.next_delta().await), [named(1, "first")]);
    assert_eq!(h.state().await, SyncState::Live);

    // Then it reports the refused epoch and waits, making no request
    assert!(matches!(h.next().await, Seen::AuthRejected(Epoch(1))));
    assert_eq!(h.state().await, SyncState::WaitingForSignIn);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(h.request_count(), 2);

    // When a new credential is published, then it resumes at the same offset and handle
    h.credential
        .send_replace(Some(credential(2, "second-session")));
    assert_eq!(h.state().await, SyncState::Live);
    let delta = h.delta().await;
    assert_eq!(
        (delta.kind, tasks(&delta)),
        (DeltaKind::UpToDate, vec![named(2, "after sign-in")])
    );
    let resumed = h.request(2);
    assert!(
        resumed.starts_with("GET /v2/tasks?offset=4_2&handle=h1&live=true "),
        "{resumed}"
    );
    assert!(resumed.contains("authorization: Bearer second-session"));
}

#[tokio::test]
async fn a_row_that_does_not_decode_is_skipped_and_counted_and_the_shape_stays_live() {
    let mut nameless = task(2, "x");
    nameless["value"]
        .as_object_mut()
        .map(|value: &mut Map<String, Value>| value.remove("name"));
    let mut h = start(vec![
        ok(
            "h1",
            "0_0",
            body(&[task(1, "good"), nameless, up_to_date()]),
        ),
        ok("h1", "1_0", body(&[task(3, "later"), up_to_date()])),
    ])
    .await;
    let delta = h.next_delta().await;
    assert_eq!(tasks(&delta), [named(1, "good")]);
    assert_eq!(delta.rejected.len(), 1);
    assert_eq!(delta.rejected[0].key, id(2));
    assert_eq!(delta.rejected[0].error.what, "task row");
    assert_eq!(h.state().await, SyncState::Live);
    assert_eq!(tasks(&h.delta().await), [named(3, "later")]);
}

#[tokio::test]
async fn a_large_first_load_flushes_every_400_rows_then_once_at_up_to_date() {
    let mut messages: Vec<Value> = (0..1000).map(|n| task(n, "row")).collect();
    messages.push(up_to_date());
    let mut h = start(vec![ok("h1", "0_0", body(&messages))]).await;
    let mut kinds = Vec::new();
    while kinds.last().map(|(kind, _)| *kind) != Some(DeltaKind::UpToDate) {
        let delta = h.next_delta().await;
        kinds.push((delta.kind, tasks(&delta).len()));
    }
    assert_eq!(
        kinds,
        [
            (DeltaKind::Partial, 400),
            (DeltaKind::Partial, 400),
            (DeltaKind::UpToDate, 200)
        ]
    );
}

#[tokio::test]
async fn a_first_load_row_waits_at_most_the_flush_interval_while_the_body_stalls() {
    // Given a first response whose body stalls after one row until the test releases it
    let (release, held) = oneshot::channel();
    let first = Value::Array(vec![task(1, "early")]).to_string();
    let open = first.strip_suffix(']').unwrap().to_owned() + ",";
    let rest = Value::Array(vec![task(2, "late"), up_to_date()]).to_string();
    let rest = rest.strip_prefix('[').unwrap().to_owned();
    let mut h = start(vec![ok(
        "h1",
        "0_0",
        vec![Part::Bytes(open), Part::Wait(held), Part::Bytes(rest)],
    )])
    .await;

    // Then the early row arrives as a partial delta while the body is still open
    let partial = h.next_delta().await;
    assert_eq!(
        (partial.kind, tasks(&partial)),
        (DeltaKind::Partial, vec![named(1, "early")])
    );
    release.send(()).unwrap();
    let rest = h.next_delta().await;
    assert_eq!(
        (rest.kind, tasks(&rest)),
        (DeltaKind::UpToDate, vec![named(2, "late")])
    );
}

#[tokio::test]
async fn transient_failures_retry_with_backoff_and_recover_to_live() {
    // Given a 503, a body that breaks off inside an element, and a bad schema header
    let mut bad_schema = ok("h1", "0_0", body(&[task(9, "never"), up_to_date()]));
    bad_schema.headers[2].1 = "not json".into();
    let mut h = start(vec![
        status(503),
        ok("h1", "0_0", vec![Part::Bytes("[{\"key\":".into())]),
        bad_schema,
        ok("h1", "0_0", body(&[task(1, "ok"), up_to_date()])),
    ])
    .await;
    let mut faults = Vec::new();
    loop {
        match h.next().await {
            Seen::State(SyncState::Retrying { attempt, fault, .. }) => {
                faults.push((attempt, fault));
            }
            Seen::State(SyncState::Live) => break,
            _ => {}
        }
    }
    assert_eq!(
        faults,
        [
            (1, SyncFault::Status { status: 503 }),
            (2, SyncFault::BodyBroken),
            (3, SyncFault::Schema)
        ]
    );
    assert!(h.request(3).starts_with("GET /v2/tasks?offset=-1 "));
}

#[tokio::test]
async fn a_missing_route_or_a_refused_scoped_id_stops_for_good() {
    let mut h = start(vec![status(404)]).await;
    let stopped = h.until_state(|s| matches!(s, SyncState::Stopped(_))).await;
    assert_eq!(stopped, SyncState::Stopped(StopCause::RouteMissing));

    let scoped = Route::TaskSessions(TaskId::parse(&id(1)).unwrap());
    let mut h = start_as::<Task>(scoped, vec![status(400)], Rows::Tasks).await;
    let stopped = h.until_state(|s| matches!(s, SyncState::Stopped(_))).await;
    assert_eq!(stopped, SyncState::Stopped(StopCause::RouteMissing));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(
        h.request_count(),
        1,
        "a stopped follower makes no more requests"
    );
}

#[derive(Clone)]
struct Explodes;

impl ShapeRow for Explodes {
    const WHAT: &'static str = "row that panics";

    fn decode(_: &Map<String, Value>) -> Result<Self, crate::error::DecodeError> {
        panic!("a decoder bug");
    }
}

#[tokio::test]
async fn a_panic_in_the_follower_is_reported_as_stopped() {
    let mut h = start_as::<Explodes>(
        Route::Tasks,
        vec![ok("h1", "0_0", body(&[task(1, "boom"), up_to_date()]))],
        |_| Rows::Tasks(Vec::new()),
    )
    .await;
    let stopped = h.until_state(|s| matches!(s, SyncState::Stopped(_))).await;
    assert_eq!(stopped, SyncState::Stopped(StopCause::Panicked));
}

#[tokio::test]
async fn a_400_retries_a_route_that_names_no_id_and_stops_one_that_does() {
    // Given the hosts of every session, whose path carries no id the proxy could refuse
    let mut hosts =
        start_as::<SessionHost>(Route::SessionHosts, vec![status(400)], Rows::SessionHosts).await;
    let retrying = hosts
        .until_state(|s| matches!(s, SyncState::Retrying { .. } | SyncState::Stopped(_)))
        .await;
    assert!(
        matches!(retrying, SyncState::Retrying { .. }),
        "{retrying:?}"
    );

    // Given the sessions of one task, when the proxy refuses the task's id
    let mut scoped = start_as::<Session>(
        Route::TaskSessions("t1".into()),
        vec![status(400)],
        Rows::Sessions,
    )
    .await;
    let stopped = scoped
        .until_state(|s| matches!(s, SyncState::Retrying { .. } | SyncState::Stopped(_)))
        .await;
    assert!(matches!(stopped, SyncState::Stopped(_)), "{stopped:?}");
}

#[test]
fn the_failure_table_maps_each_status() {
    assert_eq!(classify(200, false), Answer::Body);
    assert_eq!(classify(204, true), Answer::Nothing);
    assert_eq!(classify(409, false), Answer::Refetch);
    assert_eq!(classify(401, false), Answer::SignedOut);
    assert_eq!(classify(404, false), Answer::Missing);
    assert_eq!(classify(400, true), Answer::Missing);
    for status in [400, 403, 429, 500, 503] {
        assert_eq!(
            classify(status, false),
            Answer::Retry(SyncFault::Status { status })
        );
    }
}
