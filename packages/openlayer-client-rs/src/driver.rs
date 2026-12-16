//! The I/O edge. Runs the client's commands on the tokio runtime and sends what it learns back
//! as inputs. It decides nothing: retry and confirmation policy, auth transitions, and which
//! readers run all live in the client.
//!
//! Every spawn goes through one wrapper that turns a panic into a terminal state report
//! (`StopCause::Panicked`), so no reader can vanish unseen.
//!
//! Every task it spawns is one of: a shape follower (never returns), a live reader (never
//! returns), a post (always returns exactly one `Posted`), the device-login poll (returns one
//! auth input), or a session-file operation (returns one auth input). A task that cannot end
//! cannot end silently; a task that can end always reports.

use std::collections::HashMap;
use std::convert::Infallible;

use tokio::sync::{mpsc, watch};
use tokio::task::AbortHandle;

use crate::api::Api;
use crate::auth::{Credential, SessionFile};
use crate::client::{Cmd, CmdKind, Input, SubId};
use crate::domain::SessionId;
use crate::env::Environment;
use crate::sync::follower::FollowerCtx;

/// Inputs waiting for the loop. Bounded, so a slow loop slows the readers instead of growing.
pub struct Inbox(mpsc::Receiver<Input>);

/// Capacity of the inbox. A first load sends a partial delta per 400 rows, so this holds
/// a whole p90 session's load several times over.
const INBOX_CAPACITY: usize = 1024;

impl Inbox {
    pub async fn recv(&mut self) -> Option<Input> {
        self.0.recv().await
    }

    /// Drains what is already waiting, so one frame covers a burst.
    pub fn try_recv(&mut self) -> Option<Input> {
        self.0.try_recv().ok()
    }
}

pub struct Driver {
    environment: Environment,
    file: SessionFile,
    /// Built on the first command, after the first frame: loading TLS roots is not free.
    http: Option<reqwest::Client>,
    credential: watch::Sender<Option<Credential>>,
    out: mpsc::Sender<Input>,
    readers: HashMap<SubId, AbortHandle>,
    login: Option<AbortHandle>,
}

impl Driver {
    /// No I/O and no task: safe before the first frame.
    pub fn new(environment: &Environment) -> (Self, Inbox) {
        let (out, inbox) = mpsc::channel(INBOX_CAPACITY);
        let (credential, _) = watch::channel(None);
        (
            Self {
                environment: environment.clone(),
                file: SessionFile::of(environment),
                http: None,
                credential,
                out,
                readers: HashMap::new(),
                login: None,
            },
            Inbox(inbox),
        )
    }

    /// Runs one command without blocking. Must be called inside the runtime.
    pub fn run(&mut self, cmd: Cmd) {
        match cmd.0 {
            CmdKind::Start { sub, want } => {
                // TODO: spawn follow::<R>(route, sub, ctx, Rows::X) picking R by one exhaustive
                // match on Route, or read_live(session, sub, ..) for Want::Live; keep the
                // AbortHandle under `sub`.
                let _ = (sub, want, self.follower_ctx());
                todo!()
            }
            CmdKind::Stop { sub } => {
                if let Some(task) = self.readers.remove(&sub) {
                    task.abort();
                }
            }
            CmdKind::Post(post) => {
                // TODO: spawn: api(current credential).continue/resolve/interrupt; send exactly
                // one Input Posted{write, result}; a 401 also sends AuthRejected(epoch). Never
                // retried here: the ledger decides, and it never retries (ADR 0011).
                let _ = post;
                todo!()
            }
            CmdKind::Auth(effect) => {
                // TODO: Use(c) -> credential.send_replace(c) (parked followers, readers, and
                // writes wake on the new epoch); BeginDeviceLogin -> spawn device_login;
                // CancelDeviceLogin -> abort `login`; ClearFileIf -> spawn_blocking
                // file.clear_if; EndSession -> api.end_session then file.clear_if.
                let _ = (effect, &self.file, &mut self.login);
                todo!()
            }
        }
    }

    fn follower_ctx(&mut self) -> FollowerCtx {
        // TODO: build `http` once (rustls, platform roots so Caddy's local CA works for
        // devstack; gzip on, so every shape request sends `accept-encoding: gzip`, ADR 0010),
        // sync origin with a trailing slash, credential.subscribe(), out.clone().
        let _ = (
            &self.environment,
            &mut self.http,
            &self.credential,
            &self.out,
        );
        todo!()
    }
}

/// Follows a session's durable stream until aborted (the live-text half of session follow).
///
/// Hydrate (`Api::hydrate_stream`, bounded `NOT_FOUND` retries), then long-poll
/// `{sync}/streams/sessions/{id}?offset&live=long-poll&cursor`. Every 30 s a HEAD probe with a
/// 10 s timeout checks liveness (stream-liveness, stream-probe); HEAD does not extend the TTL.
/// A 404 on a read or a probe reports `Gone` and re-hydrates. An early EOF reconnects. A 401
/// reports `AuthRejected` and `WaitingForSignIn`, then waits for a new credential epoch.
/// Every other failure reports `Retrying` with backoff. A value that does not parse is
/// counted as `LiveFault::Malformed` and skipped. Nothing here returns.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
async fn read_live(
    session: SessionId,
    sub: SubId,
    ctx: FollowerCtx,
    api: watch::Receiver<Option<Api>>,
) -> Infallible {
    let _ = (session, sub, ctx, api);
    todo!()
}

/// `auth.device.begin {client: 'tui'}`, then `auth.device.poll` at the interval until
/// `expiresAt`: `slow_down` raises the interval for good (`auth::next_poll_interval`),
/// `IDENTITY_PROVIDER_UNAVAILABLE` keeps polling, `LOGIN_REJECTED` ends with its reason. On
/// `complete` the session is saved to the TUI's file before `SignedIn` is reported, so a
/// crash after sign-in never asks again.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
async fn device_login(api: Api, file: SessionFile, out: mpsc::Sender<Input>) {
    let _ = (api, file, out);
    todo!()
}
