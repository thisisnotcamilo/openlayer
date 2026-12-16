//! In-progress text from the session's durable stream (ADR-37, stage two).
//!
//! The stream is best effort: it expires after an hour, stops at the daemon's first failed
//! append, and is refilled through the API (S8 section 2). Nothing here is the source of truth.
//!
//! The reader uses `live=long-poll`, not SSE: the server answers a waiting poll as soon as a
//! value is appended, so latency is one round trip, and each reply is a plain JSON array with
//! the next offset in headers, the same request loop as the shape sync. SSE would need a frame
//! parser and `control` events for no lower latency at typing speed.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;
use tokio::sync::watch;
use url::Url;

use crate::Result;
use crate::domain::{EventId, SessionId};
use crate::environment::Credential;

#[derive(Debug, Clone, Default)]
pub struct LiveText {
    /// Blocks in stream order, keyed by the `conversation_event_id` their saved row will use.
    pub blocks: Vec<LiveBlock>,
    /// When the stream reply behind this text arrived, so the shell can time it to the screen.
    pub received_at: Option<Instant>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveBlock {
    pub conversation_event_id: EventId,
    pub kind: LiveBlockKind,
    pub text: String,
    /// `text_block_stop` or `thinking_block_stop` arrived; the saved row is next.
    pub finished: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveBlockKind {
    Text,
    Thinking,
}

/// One Durable State change as the daemon appends it: `{type, key, value, headers}`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct StreamValue {
    #[serde(rename = "type")]
    kind: String,
    key: String,
    #[serde(default)]
    value: Option<Value>,
    headers: ChangeHeaders,
}

#[derive(Debug, Clone, Deserialize)]
struct ChangeHeaders {
    operation: String,
}

#[derive(Deserialize)]
struct BlockValue {
    conversation_event_id: EventId,
    #[serde(default)]
    content: String,
}

/// `LiveText` plus the stream keys behind each block, because a `delete` names the
/// stream row's key, not the block's `conversation_event_id`.
#[derive(Debug, Default)]
pub(crate) struct LiveTextState {
    pub(crate) text: LiveText,
    block_of_key: HashMap<String, EventId>,
}

impl LiveTextState {
    /// Applies one change; returns whether `text` changed.
    pub(crate) fn apply(&mut self, change: StreamValue) -> bool {
        let (kind, part) = match change.kind.as_str() {
            "text_block_start" => (LiveBlockKind::Text, Part::Start),
            "text_delta" => (LiveBlockKind::Text, Part::Delta),
            "text_block_stop" => (LiveBlockKind::Text, Part::Stop),
            "thinking_block_start" => (LiveBlockKind::Thinking, Part::Start),
            "thinking_delta" => (LiveBlockKind::Thinking, Part::Delta),
            "thinking_block_stop" => (LiveBlockKind::Thinking, Part::Stop),
            // Saved rows come from the events shape; message markers carry no text.
            _ => return false,
        };
        if change.headers.operation == "delete" {
            // The daemon deletes every row of a block it discards, so the first one removes it.
            let Some(id) = self.block_of_key.remove(&change.key) else {
                return false;
            };
            let before = self.text.blocks.len();
            self.text
                .blocks
                .retain(|block| block.conversation_event_id != id);
            return self.text.blocks.len() != before;
        }
        if self.block_of_key.contains_key(&change.key) {
            return false;
        }
        let Some(value) = change
            .value
            .and_then(|value| serde_json::from_value::<BlockValue>(value).ok())
        else {
            return false;
        };
        self.block_of_key
            .insert(change.key, value.conversation_event_id.clone());
        let index = match self
            .text
            .blocks
            .iter()
            .position(|block| block.conversation_event_id == value.conversation_event_id)
        {
            Some(index) => index,
            None => {
                self.text.blocks.push(LiveBlock {
                    conversation_event_id: value.conversation_event_id,
                    kind,
                    text: String::new(),
                    finished: false,
                });
                self.text.blocks.len() - 1
            }
        };
        let block = &mut self.text.blocks[index];
        match part {
            Part::Start => {}
            Part::Delta => block.text.push_str(&value.content),
            Part::Stop => block.finished = true,
        }
        true
    }
}

enum Part {
    Start,
    Delta,
    Stop,
}

const RETRY_START: Duration = Duration::from_secs(1);
const RETRY_MAX: Duration = Duration::from_secs(30);

/// Hydrates, then follows `${sync_origin}/streams/sessions/<id>` until the stream is closed,
/// gone, refused, or every receiver is dropped. `hydrate` is `ApiClient::hydrate_session_stream`
/// in production; a failed hydration still tries the read, since the stream may exist anyway.
/// Must be called inside a tokio runtime.
pub(crate) fn follow_live_text(
    sync_origin: Url,
    credential: Credential,
    session: SessionId,
    hydrate: impl Future<Output = Result<()>> + Send + 'static,
) -> watch::Receiver<Arc<LiveText>> {
    let (tx, rx) = watch::channel(Arc::new(LiveText::default()));
    tokio::spawn(async move {
        tokio::select! {
            () = read_stream(&tx, sync_origin, credential, session, hydrate) => {},
            () = tx.closed() => {},
        }
    });
    rx
}

async fn read_stream(
    tx: &watch::Sender<Arc<LiveText>>,
    mut sync_origin: Url,
    credential: Credential,
    session: SessionId,
    hydrate: impl Future<Output = Result<()>>,
) {
    let _ = hydrate.await;
    // Joining relative paths keeps an origin's path prefix only when it ends in a slash.
    if !sync_origin.path().ends_with('/') {
        sync_origin.set_path(&format!("{}/", sync_origin.path()));
    }
    let Ok(url) = sync_origin.join(&format!("streams/sessions/{session}")) else {
        return;
    };
    let Ok(http) = reqwest::Client::builder()
        // The server holds an idle long-poll for about 30 s; leave headroom before giving up on it.
        .timeout(Duration::from_secs(60))
        .build()
    else {
        return;
    };
    let mut state = LiveTextState::default();
    let mut offset = "-1".to_owned();
    let mut cursor: Option<String> = None;
    let mut retry = RETRY_START;
    loop {
        let mut request = url.clone();
        {
            let mut query = request.query_pairs_mut();
            query.append_pair("offset", &offset);
            query.append_pair("live", "long-poll");
            if let Some(cursor) = &cursor {
                query.append_pair("cursor", cursor);
            }
        }
        let reply = match http
            .get(request)
            .bearer_auth(credential.bearer())
            .send()
            .await
        {
            Ok(response) if response.status().is_client_error() => return,
            Ok(response) if response.status().is_success() => read_reply(response).await,
            _ => None,
        };
        let Some(reply) = reply else {
            tokio::time::sleep(retry).await;
            retry = (retry * 2).min(RETRY_MAX);
            continue;
        };
        retry = RETRY_START;
        let mut changed = false;
        for value in reply.values {
            if let Ok(change) = serde_json::from_value::<StreamValue>(value) {
                changed |= state.apply(change);
            }
        }
        if changed {
            state.text.received_at = Some(Instant::now());
            tx.send_replace(Arc::new(state.text.clone()));
        }
        // Without a next offset the same read would repeat forever.
        let Some(next) = reply.next_offset else {
            return;
        };
        if reply.closed {
            return;
        }
        offset = next;
        cursor = reply.cursor.or(cursor);
    }
}

struct Reply {
    values: Vec<Value>,
    next_offset: Option<String>,
    cursor: Option<String>,
    closed: bool,
}

/// `None` means retry: the body broke off or did not decode.
async fn read_reply(response: reqwest::Response) -> Option<Reply> {
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    };
    let next_offset = header("stream-next-offset");
    let cursor = header("stream-cursor");
    let closed = header("stream-closed").as_deref() == Some("true");
    let no_content = response.status() == reqwest::StatusCode::NO_CONTENT;
    let values = if no_content {
        Vec::new()
    } else {
        serde_json::from_slice(&response.bytes().await.ok()?).ok()?
    };
    Some(Reply {
        values,
        next_offset,
        cursor,
        closed,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    const BLOCK: &str = "01a27114-cad0-7903-89d0-cd20a6879419";
    const OTHER: &str = "01a27114-cad0-7903-89d0-cd20a687941a";

    /// A wire value as `stream-producer.service.ts` appends it.
    fn insert(kind: &str, key: &str, block: &str, content: Option<&str>) -> Value {
        let mut value = json!({"id": key, "session_id": "s1", "message_seq": 0, "timestamp": 1,
            "type": kind, "block_seq": 0, "conversation_event_id": block});
        if let Some(content) = content {
            value["content"] = json!(content);
            value["delta_seq"] = json!(0);
        }
        json!({"type": kind, "key": key, "value": value,
            "headers": {"operation": "insert", "timestamp": "2026-12-13T20:25:20.512Z"}})
    }

    fn delete(kind: &str, key: &str) -> Value {
        json!({"type": kind, "key": key,
            "headers": {"operation": "delete", "timestamp": "2026-12-13T20:25:21.000Z"}})
    }

    fn apply_all(values: Vec<Value>) -> LiveText {
        let mut state = LiveTextState::default();
        for value in values {
            state.apply(serde_json::from_value(value).unwrap());
        }
        state.text
    }

    #[test]
    fn text_and_thinking_blocks_build_up_from_deltas_in_stream_order() {
        // Given a thinking block that finishes, then a text block still typing, with message markers
        let text = apply_all(vec![
            json!({"type": "message_start", "key": "m1", "value": {"id": "m1", "session_id": "s1",
                "message_seq": 0, "timestamp": 1, "type": "message_start"}, "headers": {"operation": "insert"}}),
            insert("thinking_block_start", "k1", OTHER, None),
            insert("thinking_delta", "k2", OTHER, Some("Let me ")),
            insert("thinking_delta", "k3", OTHER, Some("look.")),
            insert("thinking_block_stop", "k4", OTHER, None),
            insert("text_block_start", "k5", BLOCK, None),
            insert("text_delta", "k6", BLOCK, Some("Hel")),
            insert("text_delta", "k7", BLOCK, Some("lo")),
        ]);
        // Then both blocks show, thinking first, and only the stopped one is finished
        assert_eq!(
            text.blocks,
            vec![
                LiveBlock {
                    conversation_event_id: OTHER.into(),
                    kind: LiveBlockKind::Thinking,
                    text: "Let me look.".into(),
                    finished: true,
                },
                LiveBlock {
                    conversation_event_id: BLOCK.into(),
                    kind: LiveBlockKind::Text,
                    text: "Hello".into(),
                    finished: false,
                },
            ]
        );
    }

    #[test]
    fn a_hydrated_conversation_event_and_a_replayed_delta_add_nothing() {
        // Given a hydrated saved row (message_seq -1), a delta, and the same delta key again
        let text = apply_all(vec![
            json!({"type": "conversation_event", "key": BLOCK, "headers": {"operation": "insert"},
                "value": {"id": BLOCK, "conversation_event_id": BLOCK, "message_seq": -1,
                    "event_type": "message", "role": "user", "content": "saved"}}),
            insert("text_delta", "k1", OTHER, Some("once")),
            insert("text_delta", "k1", OTHER, Some("once")),
        ]);
        // Then only the live block exists and the delta counts once
        assert_eq!(text.blocks.len(), 1);
        assert_eq!(text.blocks[0].text, "once");
    }

    #[test]
    fn deleting_a_discarded_blocks_rows_removes_the_block() {
        // Given two blocks, then the daemon discards the first: deletes for its start and delta keys
        let text = apply_all(vec![
            insert("text_block_start", "k1", BLOCK, None),
            insert("text_delta", "k2", BLOCK, Some("draft")),
            insert("text_block_start", "k3", OTHER, None),
            delete("text_block_start", "k1"),
            delete("text_delta", "k2"),
        ]);
        // Then only the second block is left
        assert_eq!(text.blocks.len(), 1);
        assert_eq!(text.blocks[0].conversation_event_id, OTHER);
    }

    /// One scripted reply: status, extra headers, body.
    type Reply = (u16, Vec<(&'static str, &'static str)>, String);

    /// Answers requests in order from `replies`, then refuses with 404. Returns the origin
    /// and each request's head.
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
                let (status, headers, body) =
                    replies.next().unwrap_or((404, Vec::new(), String::new()));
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

    #[tokio::test]
    async fn the_reader_resumes_from_each_offset_with_the_bearer_and_stops_when_closed() {
        // Given a catch-up reply, an idle long-poll timeout (204), then a reply that closes the stream
        let (origin, seen) = scripted_server(vec![
            (
                200,
                vec![("stream-next-offset", "0_10"), ("stream-cursor", "c1")],
                json!([
                    insert("text_block_start", "k1", BLOCK, None),
                    insert("text_delta", "k2", BLOCK, Some("Hi"))
                ])
                .to_string(),
            ),
            (
                204,
                vec![("stream-next-offset", "0_10"), ("stream-cursor", "c2")],
                String::new(),
            ),
            (
                200,
                vec![("stream-next-offset", "0_20"), ("stream-closed", "true")],
                json!([insert("text_block_stop", "k3", BLOCK, None)]).to_string(),
            ),
        ])
        .await;
        let hydrated = Arc::new(Mutex::new(false));
        let mark = hydrated.clone();
        let mut rx = follow_live_text(
            origin,
            Credential("test-session".into()),
            "s1".into(),
            async move {
                *mark.lock().unwrap() = true;
                Ok(())
            },
        );

        // Then the channel ends with the finished block, and closes once the reader stops
        let mut last = rx.borrow().clone();
        while tokio::time::timeout(Duration::from_secs(5), rx.changed())
            .await
            .unwrap()
            .is_ok()
        {
            last = rx.borrow_and_update().clone();
        }
        assert_eq!(last.blocks.len(), 1);
        assert_eq!(last.blocks[0].text, "Hi");
        assert!(last.blocks[0].finished);
        assert!(*hydrated.lock().unwrap());

        // And each request carried the bearer and the previous reply's offset and cursor
        let seen = seen.lock().unwrap();
        let targets: Vec<&str> = seen
            .iter()
            .map(|head| head.split(' ').nth(1).unwrap())
            .collect();
        assert_eq!(
            targets,
            vec![
                "/streams/sessions/s1?offset=-1&live=long-poll",
                "/streams/sessions/s1?offset=0_10&live=long-poll&cursor=c1",
                "/streams/sessions/s1?offset=0_10&live=long-poll&cursor=c2",
            ]
        );
        assert!(seen.iter().all(|head| {
            head.to_ascii_lowercase()
                .contains("authorization: bearer test-session")
        }));
    }

    #[tokio::test]
    async fn a_missing_stream_stops_the_reader_quietly() {
        // Given a server with no stream for the session, and a hydration that failed
        let (origin, seen) = scripted_server(Vec::new()).await;
        let mut rx = follow_live_text(
            origin,
            Credential("test-session".into()),
            "s1".into(),
            async { Err(crate::Error::Transport("hydration failed".into())) },
        );

        // Then the reader still tries once, gets 404, and ends with no text
        let ended = tokio::time::timeout(Duration::from_secs(5), rx.changed())
            .await
            .unwrap();
        assert!(ended.is_err());
        assert!(rx.borrow().blocks.is_empty());
        assert_eq!(seen.lock().unwrap().len(), 1);
    }
}
