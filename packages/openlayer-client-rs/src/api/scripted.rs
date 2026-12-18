//! A minimal HTTP/1.1 server for tests: it answers requests in order from a script and
//! records each one. Once the script runs out it holds the connection open without replying,
//! the way an idle long-poll looks.

use std::fmt::Write as _;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use super::Api;
use crate::auth::{Credential, Epoch, SavedSession};
use crate::env::Origins;

pub(crate) struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
    /// Declares a longer body than it sends, then closes: an early EOF.
    truncated: bool,
}

impl Reply {
    pub(crate) fn json(status: u16, body: &serde_json::Value) -> Self {
        Self {
            status,
            headers: vec![("content-type".into(), "application/json".into())],
            body: body.to_string(),
            truncated: false,
        }
    }

    pub(crate) fn text(status: u16, body: String) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body,
            truncated: false,
        }
    }

    pub(crate) fn header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    pub(crate) fn truncated(mut self) -> Self {
        self.truncated = true;
        self
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Seen {
    pub(crate) method: String,
    /// Path and query, as sent.
    pub(crate) target: String,
    pub(crate) authorization: Option<String>,
    pub(crate) body: serde_json::Value,
    pub(crate) at: Instant,
}

pub(crate) type Log = Arc<Mutex<Vec<Seen>>>;

/// Starts the server and returns its origin and the request log.
pub(crate) async fn serve(script: Vec<Reply>) -> (Url, Log) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    let log = Log::default();
    let seen = log.clone();
    tokio::spawn(async move {
        let mut script = script.into_iter();
        let mut held = Vec::new();
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let Some(request) = read_request(&mut socket).await else {
                continue;
            };
            let head_only = request.method == "HEAD";
            seen.lock().unwrap().push(request);
            let Some(reply) = script.next() else {
                held.push(socket);
                continue;
            };
            let declared = if reply.truncated {
                reply.body.len() + 100
            } else {
                reply.body.len()
            };
            let mut bytes = format!("HTTP/1.1 {} X\r\n", reply.status);
            for (name, value) in &reply.headers {
                let _ = write!(bytes, "{name}: {value}\r\n");
            }
            let _ = write!(
                bytes,
                "content-length: {declared}\r\nconnection: close\r\n\r\n"
            );
            if !head_only {
                bytes.push_str(&reply.body);
            }
            let _ = socket.write_all(bytes.as_bytes()).await;
            let _ = socket.shutdown().await;
        }
    });
    (origin, log)
}

async fn read_request(socket: &mut tokio::net::TcpStream) -> Option<Seen> {
    let mut request = Vec::new();
    let mut buffer = [0_u8; 4096];
    let head_end = loop {
        let read = socket.read(&mut buffer).await.ok()?;
        if read == 0 {
            return None;
        }
        request.extend_from_slice(&buffer[..read]);
        if let Some(at) = request.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
    };
    let head = String::from_utf8_lossy(&request[..head_end]).into_owned();
    let header = |name: &str| {
        head.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case(name)
                .then(|| value.trim().to_owned())
        })
    };
    let length: usize = header("content-length").map_or(0, |v| v.parse().unwrap());
    while request.len() < head_end + length {
        let read = socket.read(&mut buffer).await.ok()?;
        request.extend_from_slice(&buffer[..read]);
    }
    let mut first = head.split(' ');
    Some(Seen {
        method: first.next().unwrap_or_default().to_owned(),
        target: first.next().unwrap_or_default().to_owned(),
        authorization: header("authorization"),
        body: serde_json::from_slice(&request[head_end..]).unwrap_or_default(),
        at: Instant::now(),
    })
}

pub(crate) fn credential(session: &str, epoch: u32) -> Credential {
    Credential {
        saved: SavedSession {
            session: session.into(),
            expires_at_ms: None,
            idle_expires_at_ms: None,
        },
        epoch: Epoch(epoch),
    }
}

/// A procedure client for the scripted server, which is also its sync origin.
pub(crate) fn api_at(origin: &Url, credential: Option<&Credential>) -> Api {
    let origins = Origins {
        api: origin.clone(),
        sync: origin.clone(),
        app: origin.clone(),
    };
    Api::new(&origins, credential).unwrap()
}

/// `getOrHydrate`'s answer for the session the tests follow.
#[allow(clippy::disallowed_macros, reason = "a wire value written as JSON")]
pub(crate) fn hydrated() -> Reply {
    Reply::json(
        200,
        &serde_json::json!({"streams": [{"sessionId": "019b1c2d-0000-7000-8000-000000000001",
            "status": "hydrated", "eventCount": 3}]}),
    )
}
