//! The I/O edge: runs the client's commands on tokio and sends what it learns back as inputs.

use std::collections::HashMap;
use std::convert::Infallible;
use std::future::Future;
use std::time::{Duration, Instant, SystemTime};

use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::AbortHandle;
use url::Url;

use crate::api::{Api, DevicePoll};
use crate::artifacts::{BodyKey, BodySource, BodyState};
use crate::auth::{
    AuthEffect, AuthInput, Credential, DeviceCode, Epoch, LoginFailure, SessionFile,
    next_poll_interval,
};
use crate::client::{Cmd, CmdKind, Input, InputKind, SubId, Want};
use crate::commands::ReportedCommands;
use crate::discovery;
use crate::domain::{
    Approval, Artifact, ArtifactKind, Comment, ConversationEvent, Host, QueuedMessage, Session,
    SessionHost, SessionId, Task,
};
use crate::env::{EnvKind, Environment, Origins};
use crate::error::{
    ApiError, DiscoveryError, ErrorCode, FetchFault, LiveFault, SessionFileError, StopCause,
};
use crate::sessions::launch::StoredDefaults;
use crate::sessions::live::{LiveStatus, StreamValue, stream_path};
use crate::sync::follower::{FollowerCtx, follow};
use crate::sync::{Route, Rows, SyncState};
use crate::writes::{Post, Posted, Request};

/// Inputs waiting for the loop. Bounded, so a slow loop slows the readers instead of growing.
pub struct Inbox(mpsc::Receiver<Input>);

/// Capacity of the inbox. A first load sends a partial delta per 400 rows, so this holds
/// a whole p90 session's load several times over.
const INBOX_CAPACITY: usize = 1024;

impl Inbox {
    pub async fn recv(&mut self) -> Option<Input> {
        self.0.recv().await
    }

    /// So one frame covers a burst.
    pub fn try_recv(&mut self) -> Option<Input> {
        self.0.try_recv().ok()
    }
}

pub struct Driver {
    origins: Origins,
    file: SessionFile,
    /// Built when the first reader starts: loading TLS roots is not free.
    http: Option<reqwest::Client>,
    credential: watch::Sender<Option<Credential>>,
    api: watch::Sender<Option<Api>>,
    out: mpsc::Sender<Input>,
    readers: HashMap<SubId, AbortHandle>,
    login: Option<AbortHandle>,
    /// Closes when the sign-out in progress ends.
    signing_out: Option<oneshot::Receiver<Infallible>>,
}

/// How long quitting waits for the server to end the session after `:logout`.
const SIGN_OUT_GRACE: Duration = Duration::from_secs(2);

impl Driver {
    /// Call it after the first frame: it may read the server's discovery document (ADR 0014).
    pub async fn connect(environment: &Environment) -> Result<(Self, Inbox), DiscoveryError> {
        let origins = match environment.kind() {
            EnvKind::Devstack(stack) => Origins::of_devstack(stack),
            EnvKind::Server(server) => discovery::discover(server).await?,
        };
        Ok(Self::new(environment, origins))
    }

    pub fn app_origin(&self) -> &url::Url {
        &self.origins.app
    }

    fn new(environment: &Environment, origins: Origins) -> (Self, Inbox) {
        let (out, inbox) = mpsc::channel(INBOX_CAPACITY);
        let (credential, _) = watch::channel(None);
        let (api, _) = watch::channel(None);
        (
            Self {
                origins,
                file: SessionFile::of(environment),
                http: None,
                credential,
                api,
                out,
                readers: HashMap::new(),
                login: None,
                signing_out: None,
            },
            Inbox(inbox),
        )
    }

    /// Must be called inside the runtime.
    pub fn run(&mut self, cmd: Cmd) {
        match cmd.0 {
            CmdKind::Start { sub, want } => {
                let ctx = self.follower_ctx();
                let stopped = move || {
                    Input(InputKind::ShapeState {
                        sub,
                        state: SyncState::Stopped(StopCause::Panicked),
                    })
                };
                let task = match want {
                    Want::Shape(route) => match &route {
                        Route::Tasks => self.spawn(
                            forever(follow::<Task>(route, sub, ctx, Rows::Tasks)),
                            stopped,
                        ),
                        Route::Sessions | Route::TaskSessions(_) => self.spawn(
                            forever(follow::<Session>(route, sub, ctx, Rows::Sessions)),
                            stopped,
                        ),
                        Route::SessionEvents(_) => self.spawn(
                            forever(follow::<ConversationEvent>(route, sub, ctx, Rows::Events)),
                            stopped,
                        ),
                        Route::SessionQueued(_) => self.spawn(
                            forever(follow::<QueuedMessage>(route, sub, ctx, Rows::Queued)),
                            stopped,
                        ),
                        Route::SessionApprovals(_) => self.spawn(
                            forever(follow::<Approval>(route, sub, ctx, Rows::Approvals)),
                            stopped,
                        ),
                        Route::OwnHosts => self.spawn(
                            forever(follow::<Host>(route, sub, ctx, Rows::OwnHosts)),
                            stopped,
                        ),
                        Route::SessionHosts => self.spawn(
                            forever(follow::<SessionHost>(route, sub, ctx, Rows::SessionHosts)),
                            stopped,
                        ),
                        Route::AgentSlashCommands => self.spawn(
                            forever(follow::<ReportedCommands>(
                                route,
                                sub,
                                ctx,
                                Rows::SlashCommands,
                            )),
                            stopped,
                        ),
                        Route::TaskArtifacts(_) => self.spawn(
                            forever(follow::<Artifact>(route, sub, ctx, Rows::Artifacts)),
                            stopped,
                        ),
                        Route::TaskArtifactComments(_) => self.spawn(
                            forever(follow::<Comment>(route, sub, ctx, Rows::Comments)),
                            stopped,
                        ),
                    },
                    // Bodies start through `CmdKind::Load`, which carries their source.
                    Want::Body(_) => return,
                    // shortcut: LiveStatus has no terminal variant, so a panicked live reader
                    // reports the shapes' Stopped(Panicked) under its own sub; add
                    // LiveStatus::Stopped when the client draws live health apart.
                    Want::Live(session) => self.spawn(
                        forever(read_live(session, sub, ctx, self.api.subscribe())),
                        stopped,
                    ),
                };
                if let Some(previous) = self.readers.insert(sub, task) {
                    previous.abort();
                }
            }
            CmdKind::Load {
                sub,
                key,
                kind,
                source,
            } => self.load(sub, key, kind, source),
            CmdKind::Stop { sub } => {
                if let Some(task) = self.readers.remove(&sub) {
                    task.abort();
                }
            }
            CmdKind::Post(post) => self.post(post),
            CmdKind::Auth(effect) => self.run_auth(effect),
            CmdKind::FetchMe { epoch } => self.fetch_user(epoch),
            CmdKind::FetchMembers { epoch } => self.fetch_members(epoch),
            CmdKind::FetchHostAliases { epoch } => self.fetch_host_aliases(epoch),
            CmdKind::FetchLaunchDefaults { epoch } => self.fetch_launch_defaults(epoch),
            CmdKind::DiscoverCommands { host, workspace } => {
                self.discover_commands(host, workspace);
            }
        }
    }

    /// Posts one write and answers it with exactly one `Posted`, a panic included.
    fn post(&self, Post { write, request }: Post) {
        let api = self.api.borrow().clone();
        let out = self.out.clone();
        self.spawn(
            async move {
                let result = match &api {
                    Some(api) => post(api, &request).await,
                    None => Err(ApiError::Unauthorized),
                };
                let refused = api.as_ref().and_then(Api::credential).map(|c| c.epoch);
                if let (Err(ApiError::Unauthorized), Some(epoch)) = (&result, refused) {
                    send(&out, InputKind::AuthRejected { epoch }).await;
                }
                send(&out, InputKind::Posted { write, result }).await;
            },
            // The request may have reached the server before the panic.
            move || {
                Input(InputKind::Posted {
                    write,
                    result: Err(ApiError::Unreachable),
                })
            },
        );
    }

    /// Silent and not retried, as the web asks (`context: { silent: true }`, `retry: false`):
    /// the menu keeps the host's list or the fallback either way.
    fn discover_commands(&self, host: String, workspace: String) {
        if let Some(api) = self.api.borrow().clone() {
            tokio::spawn(async move {
                let _ = api.discover_commands(&host, &workspace).await;
            });
        }
    }

    fn fetch_user(&mut self, epoch: Epoch) {
        let api = self.api.subscribe();
        let out = self.out.clone();
        self.spawn(fetch_me(api, epoch, out), move || {
            Input(InputKind::Me {
                epoch,
                user: Err(ApiError::Unreachable),
            })
        });
    }

    // Names and nicknames are labels: a failed lookup leaves ids and host names.
    fn fetch_members(&mut self, epoch: Epoch) {
        let fetch = fetch_label(
            self.api.subscribe(),
            epoch,
            self.out.clone(),
            async |api: Api| api.members().await,
            move |members| InputKind::Members { epoch, members },
        );
        self.spawn(fetch, move || {
            Input(InputKind::Members {
                epoch,
                members: Vec::new(),
            })
        });
    }

    fn fetch_host_aliases(&mut self, epoch: Epoch) {
        let fetch = fetch_label(
            self.api.subscribe(),
            epoch,
            self.out.clone(),
            async |api: Api| api.host_aliases().await,
            move |aliases| InputKind::HostAliases { epoch, aliases },
        );
        self.spawn(fetch, move || {
            Input(InputKind::HostAliases {
                epoch,
                aliases: std::collections::HashMap::new(),
            })
        });
    }

    fn fetch_launch_defaults(&mut self, epoch: Epoch) {
        let fetch = fetch_label(
            self.api.subscribe(),
            epoch,
            self.out.clone(),
            async |api: Api| api.launch_defaults().await,
            move |defaults| InputKind::LaunchDefaults { epoch, defaults },
        );
        self.spawn(fetch, move || {
            Input(InputKind::LaunchDefaults {
                epoch,
                defaults: StoredDefaults::default(),
            })
        });
    }

    fn load(&mut self, sub: SubId, key: BodyKey, kind: ArtifactKind, source: BodySource) {
        let api = self.api.subscribe();
        let out = self.out.clone();
        let task = self.spawn(load_body(sub, key, kind, source, api, out), move || {
            Input(InputKind::Body {
                sub,
                state: BodyState::Failed(FetchFault::Unreachable),
            })
        });
        if let Some(previous) = self.readers.insert(sub, task) {
            previous.abort();
        }
    }

    fn run_auth(&mut self, effect: AuthEffect) {
        match effect {
            AuthEffect::Use(credential) => {
                let api = credential
                    .as_ref()
                    .and_then(|credential| Api::new(&self.origins, Some(credential)).ok());
                self.api.send_replace(api);
                self.credential.send_replace(credential);
            }
            AuthEffect::BeginDeviceLogin => {
                if let Some(previous) = self.login.take() {
                    previous.abort();
                }
                let out = self.out.clone();
                let file = self.file.clone();
                let api = Api::new(&self.origins, None);
                self.login = Some(self.spawn(
                    async move {
                        match api {
                            Ok(api) => device_login(api, file, out).await,
                            Err(error) => {
                                let failed =
                                    AuthInput::LoginFailed(LoginFailure::Unavailable(error));
                                send(&out, InputKind::Auth(failed)).await;
                            }
                        }
                    },
                    || login_failed(ApiError::Unreachable),
                ));
            }
            AuthEffect::CancelDeviceLogin => {
                if let Some(login) = self.login.take() {
                    login.abort();
                }
            }
            AuthEffect::ClearFileIf { epoch, sent } => {
                let file = self.file.clone();
                let out = self.out.clone();
                self.spawn(
                    async move {
                        let outcome = clear_if(file, sent).await;
                        let input = AuthInput::ClearedAfterRejection { epoch, outcome };
                        send(&out, InputKind::Auth(input)).await;
                    },
                    move || {
                        Input(InputKind::Auth(AuthInput::ClearedAfterRejection {
                            epoch,
                            outcome: Err(SessionFileError::Unwritable(std::io::ErrorKind::Other)),
                        }))
                    },
                );
            }
            AuthEffect::EndSession(credential) => {
                let file = self.file.clone();
                let out = self.out.clone();
                let api = Api::new(&self.origins, Some(&credential));
                let (ended, signing_out) = oneshot::channel();
                self.signing_out = Some(signing_out);
                self.spawn(
                    async move {
                        let _ended = ended;
                        // The file goes first: it is what would sign the next start in, however
                        // long the server takes and even if it cannot be told.
                        let outcome = clear_if(file, credential.saved).await;
                        if let Ok(api) = api {
                            let _ = api.end_session().await;
                        }
                        send(&out, InputKind::Auth(AuthInput::SignedOut { outcome })).await;
                    },
                    || {
                        let outcome = Err(SessionFileError::Unwritable(std::io::ErrorKind::Other));
                        Input(InputKind::Auth(AuthInput::SignedOut { outcome }))
                    },
                );
            }
        }
    }

    /// Call it before quitting, which would cut off a sign-out still telling the server.
    pub async fn finish_sign_out(&mut self) {
        if let Some(signing_out) = self.signing_out.take() {
            let _ = tokio::time::timeout(SIGN_OUT_GRACE, signing_out).await;
        }
    }

    /// What `finish_sign_out` is for a run that quits before it has a driver: of the commands
    /// still waiting, only a sign-out matters then, and its file can go without the server.
    pub fn sign_out_unconnected(environment: &Environment, waiting: impl Iterator<Item = Cmd>) {
        for Cmd(cmd) in waiting {
            if let CmdKind::Auth(AuthEffect::EndSession(credential)) = cmd {
                // The app is gone, so there is no one left to tell that the file stayed.
                let _ = SessionFile::of(environment).clear_if(&credential.saved);
            }
        }
    }

    pub(crate) fn follower_ctx(&mut self) -> FollowerCtx {
        // reqwest's gzip feature makes every request send `accept-encoding: gzip` (ADR 0010),
        // and its rustls default verifies against the platform roots, which hold Caddy's
        // local CA for devstack.
        let http = self.http.get_or_insert_with(reqwest::Client::new).clone();
        let mut sync_origin = self.origins.sync.clone();
        if !sync_origin.path().ends_with('/') {
            sync_origin.set_path(&format!("{}/", sync_origin.path()));
        }
        FollowerCtx {
            http,
            sync_origin,
            credential: self.credential.subscribe(),
            out: self.out.clone(),
        }
    }

    /// An aborted task reports nothing; the client already stopped wanting it.
    fn spawn(
        &self,
        task: impl Future<Output = ()> + Send + 'static,
        on_panic: impl FnOnce() -> Input + Send + 'static,
    ) -> AbortHandle {
        let handle = tokio::spawn(task);
        let abort = handle.abort_handle();
        let out = self.out.clone();
        tokio::spawn(async move {
            if let Err(error) = handle.await
                && error.is_panic()
            {
                let _ = out.send(on_panic()).await;
            }
        });
        abort
    }
}

async fn forever(task: impl Future<Output = Infallible>) {
    match task.await {}
}

/// A closed inbox means the app is quitting; there is no one left to tell.
async fn send(out: &mpsc::Sender<Input>, input: InputKind) {
    let _ = out.send(Input(input)).await;
}

fn login_failed(error: ApiError) -> Input {
    Input(InputKind::Auth(AuthInput::LoginFailed(
        LoginFailure::Unavailable(error),
    )))
}

async fn post(api: &Api, request: &Request) -> Result<Posted, ApiError> {
    match request {
        Request::Continue(request) => api.continue_session(request).await.map(Posted::Continue),
        Request::Resolve(request) => api.resolve_approval(request).await.map(Posted::Txid),
        Request::Launch(request) => api.launch(request).await,
        Request::Fork(request) => api.fork_session(request).await.map(Posted::Txid),
        Request::Interrupt(session) => api.interrupt(session).await.map(Posted::Txid),
        Request::RemoveQueued { session, queued } => {
            api.delete_queued(session, queued).await.map(Posted::Txid)
        }
        Request::SendQueuedNow { session, queued } => {
            api.send_queued_now(session, queued).await.map(Posted::Txid)
        }
        Request::EditQueued {
            session,
            queued,
            text,
        } => api
            .update_queued(session, queued, text)
            .await
            .map(Posted::Txid),
        Request::UpdateSession { session, patch } => {
            api.update_session(session, patch).await.map(Posted::Txid)
        }
        Request::CreateComment(request) => api.create_comment(request).await.map(Posted::Txid),
        Request::ResolveComments(request) => api.resolve_comments(request).await.map(Posted::Txid),
    }
}

async fn load_body(
    sub: SubId,
    key: BodyKey,
    kind: ArtifactKind,
    source: BodySource,
    mut api: watch::Receiver<Option<Api>>,
    out: mpsc::Sender<Input>,
) {
    let bytes = match source {
        BodySource::Inline(text) => Ok(text.as_bytes().to_vec()),
        BodySource::Remote => {
            let mut attempt = 0;
            loop {
                let current = wait_for_api(&mut api, None).await;
                match current.download(&key.artifact, BODY_LIMIT).await {
                    Ok(bytes) if matches_hash(&bytes, &key.content_hash) => break Ok(bytes),
                    // The object was replaced after the row was read; the next row brings its hash.
                    Ok(_) => break Err(FetchFault::Changed),
                    Err(FetchFault::Unreachable | FetchFault::Storage { .. })
                        if attempt < BODY_RETRIES =>
                    {
                        tokio::time::sleep(backoff(attempt)).await;
                        attempt += 1;
                        let state = BodyState::Loading { attempt };
                        send(&out, InputKind::Body { sub, state }).await;
                    }
                    Err(fault) => break Err(fault),
                }
            }
        }
    };
    let state = match bytes {
        Ok(bytes) => {
            match tokio::task::spawn_blocking(move || crate::artifacts::parse_body(kind, bytes))
                .await
            {
                Ok(Ok(body)) => BodyState::Ready(body),
                Ok(Err(fault)) => BodyState::Failed(fault),
                Err(_) => BodyState::Failed(FetchFault::Unreachable),
            }
        }
        Err(fault) => BodyState::Failed(fault),
    };
    send(&out, InputKind::Body { sub, state }).await;
}

/// A body past this is refused, so one artifact cannot take the memory budget (ADR 0018).
const BODY_LIMIT: u64 = 32 * 1024 * 1024;
const BODY_RETRIES: u32 = 4;

/// Whether `bytes` are the version the row names. Ticket images imported by older servers carry
/// an ohash, which only the web's JavaScript can compute, so their bytes are taken as they are.
fn matches_hash(bytes: &[u8], content_hash: &str) -> bool {
    let is_sha256 =
        content_hash.len() == 64 && content_hash.bytes().all(|byte| byte.is_ascii_hexdigit());
    !is_sha256 || sha256_hex(bytes) == content_hash
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .fold(String::new(), |mut hex, byte| {
            use std::fmt::Write as _;
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

async fn clear_if(
    file: SessionFile,
    sent: crate::auth::SavedSession,
) -> Result<crate::auth::Cleared, SessionFileError> {
    tokio::task::spawn_blocking(move || file.clear_if(&sent))
        .await
        .unwrap_or(Err(SessionFileError::Unwritable(std::io::ErrorKind::Other)))
}

/// A newer credential asks for itself.
async fn fetch_me(api: watch::Receiver<Option<Api>>, epoch: Epoch, out: mpsc::Sender<Input>) {
    let mut attempt = 0;
    loop {
        let current = api.borrow().clone();
        let Some(current) =
            current.filter(|api| api.credential().is_some_and(|c| c.epoch == epoch))
        else {
            return;
        };
        match current.session_me().await {
            Ok(user) => {
                let user = Ok(user);
                return send(&out, InputKind::Me { epoch, user }).await;
            }
            Err(ApiError::Unauthorized) => {
                return send(&out, InputKind::AuthRejected { epoch }).await;
            }
            Err(_) => {
                tokio::time::sleep(backoff(attempt)).await;
                attempt += 1;
            }
        }
    }
}

/// An older server without the procedure refuses, so a refusal gives up quietly.
async fn fetch_label<T>(
    api: watch::Receiver<Option<Api>>,
    epoch: Epoch,
    out: mpsc::Sender<Input>,
    lookup: impl AsyncFn(Api) -> Result<T, ApiError>,
    found: impl Fn(T) -> InputKind,
) {
    let mut attempt = 0;
    loop {
        let current = api.borrow().clone();
        let Some(current) =
            current.filter(|api| api.credential().is_some_and(|c| c.epoch == epoch))
        else {
            return;
        };
        match lookup(current).await {
            Ok(value) => return send(&out, found(value)).await,
            Err(ApiError::Unauthorized) => {
                return send(&out, InputKind::AuthRejected { epoch }).await;
            }
            Err(ApiError::Refused { .. }) => return,
            Err(_) => {
                tokio::time::sleep(backoff(attempt)).await;
                attempt += 1;
            }
        }
    }
}

/// The stream server holds an idle long-poll about 20 s; leave headroom before calling it broken.
const LIVE_POLL_TIMEOUT: Duration = Duration::from_secs(60);
/// stream-liveness: a HEAD every 30 s; stream-probe: give it 10 s.
const PROBE_EVERY: Duration = Duration::from_secs(30);
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const RETRY_FIRST: Duration = Duration::from_millis(500);
const RETRY_MAX: Duration = Duration::from_secs(30);
const STREAM_START: &str = "-1";

enum Read {
    Values {
        values: Vec<StreamValue>,
        received_at: Instant,
        next: Next,
        closed: bool,
    },
    Nothing(Next),
    Gone,
    SignedOut,
    Fault(LiveFault),
}

/// The HEAD probe does not extend the stream's TTL.
async fn read_live(
    session: SessionId,
    sub: SubId,
    ctx: FollowerCtx,
    mut api: watch::Receiver<Option<Api>>,
) -> Infallible {
    let Ok(url) = ctx.sync_origin.join(&stream_path(&session)) else {
        // A session id is a UUID, so the join cannot fail; if it did, there is nothing to read.
        report(
            &ctx.out,
            sub,
            LiveStatus::Retrying {
                attempt: 1,
                since: Instant::now(),
                fault: LiveFault::Unreachable,
            },
        )
        .await;
        match std::future::pending::<Infallible>().await {}
    };
    let mut refused: Option<Epoch> = None;
    let mut hydrated = false;
    let mut position = Position::start();
    let mut failures: Option<(u32, Instant)> = None;
    let mut probe =
        tokio::time::interval_at(tokio::time::Instant::now() + PROBE_EVERY, PROBE_EVERY);
    probe.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let current = if let Some(current) = usable(&api, refused) {
            current
        } else {
            report(&ctx.out, sub, LiveStatus::WaitingForSignIn).await;
            wait_for_api(&mut api, refused).await
        };
        refused = None;
        let Some(credential) = current.credential().cloned() else {
            continue;
        };
        if !hydrated {
            report(&ctx.out, sub, LiveStatus::Hydrating).await;
            match current.hydrate_stream(&session).await {
                Ok(()) => {
                    hydrated = true;
                    position = Position::start();
                }
                Err(ApiError::Unauthorized) => {
                    refused = Some(park(&ctx.out, credential.epoch).await);
                    continue;
                }
                Err(error) => {
                    let fault = LiveFault::HydrateFailed(error);
                    retry(&ctx.out, sub, &mut failures, fault).await;
                    continue;
                }
            }
        }
        match read_or_probe(&ctx.http, &url, &credential, &position, &mut probe).await {
            Read::Values {
                values,
                received_at,
                next,
                closed,
            } => {
                failures = None;
                position.advance(next);
                if !values.is_empty() {
                    let live = InputKind::Live {
                        sub,
                        values,
                        received_at,
                    };
                    send(&ctx.out, live).await;
                }
                report(&ctx.out, sub, LiveStatus::Live).await;
                if closed {
                    // A closed stream answers at once; only the probe can tell it went away.
                    probe.tick().await;
                }
            }
            Read::Nothing(next) => {
                failures = None;
                position.advance(next);
                report(&ctx.out, sub, LiveStatus::Live).await;
            }
            Read::Gone => {
                let since = Instant::now();
                report(&ctx.out, sub, LiveStatus::Gone { since }).await;
                hydrated = false;
                // A stream that is gone again right after hydrating must not spin.
                let (attempt, first) = failures.unwrap_or((0, since));
                failures = Some((attempt + 1, first));
                tokio::time::sleep(backoff(attempt)).await;
            }
            Read::SignedOut => refused = Some(park(&ctx.out, credential.epoch).await),
            Read::Fault(fault) => retry(&ctx.out, sub, &mut failures, fault).await,
        }
    }
}

struct Position {
    offset: String,
    cursor: Option<String>,
}

struct Next {
    offset: Option<String>,
    cursor: Option<String>,
}

impl Position {
    fn start() -> Self {
        Self {
            offset: STREAM_START.to_owned(),
            cursor: None,
        }
    }

    fn advance(&mut self, next: Next) {
        if let Some(offset) = next.offset {
            self.offset = offset;
        }
        if let Some(cursor) = next.cursor {
            self.cursor = Some(cursor);
        }
    }
}

async fn read_or_probe(
    http: &reqwest::Client,
    url: &Url,
    credential: &Credential,
    position: &Position,
    probe: &mut tokio::time::Interval,
) -> Read {
    let poll = long_poll(http, url, credential, position);
    tokio::pin!(poll);
    loop {
        tokio::select! {
            read = &mut poll => return read,
            _ = probe.tick() => {
                if let Some(read) = liveness(http, url, credential).await {
                    return read;
                }
            }
        }
    }
}

fn usable(api: &watch::Receiver<Option<Api>>, refused: Option<Epoch>) -> Option<Api> {
    api.borrow()
        .as_ref()
        .filter(|api| {
            api.credential()
                .is_some_and(|credential| Some(credential.epoch) != refused)
        })
        .cloned()
}

/// The usable client: the current one, else the next that arrives. The current value is read
/// first, because `changed` waits for a value newer than the one this receiver last saw, and a
/// receiver subscribed after sign-in has already seen it.
async fn wait_for_api(api: &mut watch::Receiver<Option<Api>>, refused: Option<Epoch>) -> Api {
    loop {
        if let Some(current) = usable(api, refused) {
            return current;
        }
        if api.changed().await.is_err() {
            // The driver is gone, so no credential will ever come.
            return std::future::pending().await;
        }
    }
}

/// The loop reports `WaitingForSignIn` once it finds no usable credential.
async fn park(out: &mpsc::Sender<Input>, epoch: Epoch) -> Epoch {
    send(out, InputKind::AuthRejected { epoch }).await;
    epoch
}

async fn report(out: &mpsc::Sender<Input>, sub: SubId, status: LiveStatus) {
    send(out, InputKind::LiveState { sub, status }).await;
}

fn backoff(attempt: u32) -> Duration {
    RETRY_FIRST
        .saturating_mul(1 << attempt.min(6))
        .min(RETRY_MAX)
}

async fn retry(
    out: &mpsc::Sender<Input>,
    sub: SubId,
    failures: &mut Option<(u32, Instant)>,
    fault: LiveFault,
) {
    let (attempt, since) = failures.unwrap_or((0, Instant::now()));
    *failures = Some((attempt + 1, since));
    report(
        out,
        sub,
        LiveStatus::Retrying {
            attempt: attempt + 1,
            since,
            fault,
        },
    )
    .await;
    tokio::time::sleep(backoff(attempt)).await;
}

async fn long_poll(
    http: &reqwest::Client,
    url: &Url,
    credential: &Credential,
    position: &Position,
) -> Read {
    let mut request = url.clone();
    {
        let mut query = request.query_pairs_mut();
        query.append_pair("offset", &position.offset);
        query.append_pair("live", "long-poll");
        if let Some(cursor) = &position.cursor {
            query.append_pair("cursor", cursor);
        }
    }
    let Ok(response) = http
        .get(request)
        .bearer_auth(&*credential.saved.session)
        .timeout(LIVE_POLL_TIMEOUT)
        .send()
        .await
    else {
        return Read::Fault(LiveFault::Unreachable);
    };
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    };
    let next = Next {
        offset: header("stream-next-offset"),
        cursor: header("stream-cursor"),
    };
    let closed = header("stream-closed").as_deref() == Some("true");
    match response.status().as_u16() {
        204 => Read::Nothing(next),
        200 => {
            // Without a next offset the same read would repeat forever.
            if next.offset.is_none() {
                return Read::Fault(LiveFault::Malformed);
            }
            let Ok(body) = response.bytes().await else {
                return Read::Fault(LiveFault::BodyBroken);
            };
            let received_at = Instant::now();
            let Ok(raw) = serde_json::from_slice::<Vec<serde_json::Value>>(&body) else {
                return Read::Fault(LiveFault::Malformed);
            };
            let values = raw
                .into_iter()
                .filter_map(|value| serde_json::from_value(value).ok())
                .collect();
            Read::Values {
                values,
                received_at,
                next,
                closed,
            }
        }
        401 => Read::SignedOut,
        404 => Read::Gone,
        status => Read::Fault(LiveFault::Status { status }),
    }
}

/// `None` while the stream exists or the probe could not tell; the long-poll reports those.
async fn liveness(http: &reqwest::Client, url: &Url, credential: &Credential) -> Option<Read> {
    let response = http
        .head(url.clone())
        .bearer_auth(&*credential.saved.session)
        .timeout(PROBE_TIMEOUT)
        .send()
        .await
        .ok()?;
    match response.status().as_u16() {
        404 => Some(Read::Gone),
        401 => Some(Read::SignedOut),
        _ => None,
    }
}

/// The session is saved before `SignedIn` is reported, so a crash after sign-in never asks again.
async fn device_login(api: Api, file: SessionFile, out: mpsc::Sender<Input>) {
    let grant = match api.device_begin().await {
        Ok(grant) => grant,
        Err(error) => {
            let _ = out.send(login_failed(error)).await;
            return;
        }
    };
    let code = DeviceCode {
        user_code: grant.user_code,
        verification_uri: grant.verification_uri_complete,
        expires_at: grant.expires_at,
    };
    send(&out, InputKind::Auth(AuthInput::DeviceCode(code))).await;
    let mut interval = grant.interval;
    let outcome = loop {
        if SystemTime::now() >= grant.expires_at {
            break Err(LoginFailure::Expired);
        }
        tokio::time::sleep(interval).await;
        match api.device_poll(&grant.device_code).await {
            // The device code outlives a short identity provider outage.
            Ok(DevicePoll::Pending)
            | Err(ApiError::Server {
                code: ErrorCode::IdentityProviderUnavailable,
                ..
            }) => {}
            Ok(DevicePoll::SlowDown(asked)) => interval = next_poll_interval(interval, Some(asked)),
            Ok(DevicePoll::Complete(saved)) => break Ok(saved),
            Err(ApiError::Refused {
                code: ErrorCode::LoginRejected,
                message,
                ..
            }) => break Err(LoginFailure::Rejected { reason: message }),
            Err(error) => break Err(LoginFailure::Unavailable(error)),
        }
    };
    let input = match outcome {
        Ok(saved) => {
            let kept = saved.clone();
            let written = tokio::task::spawn_blocking(move || file.save(&kept))
                .await
                .unwrap_or(Err(SessionFileError::Unwritable(std::io::ErrorKind::Other)));
            match written {
                Ok(()) => AuthInput::SignedIn(saved),
                Err(error) => AuthInput::SaveFailed(error),
            }
        }
        Err(failure) => AuthInput::LoginFailed(failure),
    };
    send(&out, InputKind::Auth(input)).await;
}

#[cfg(test)]
#[expect(
    clippy::disallowed_macros,
    reason = "test fixtures build wire values as JSON"
)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::api::scripted::{Log, Reply, api_at, credential, hydrated, serve};
    use crate::auth::{AuthState, SignedOutReason};

    const SESSION: &str = "019b1c2d-0000-7000-8000-000000000001";
    const SUB: SubId = SubId(7);

    /// One input as text, since inputs carry credentials and have no `Debug`.
    fn said(input: Input) -> String {
        match input.0 {
            InputKind::LiveState { sub, status } => {
                assert_eq!(sub, SUB);
                match status {
                    LiveStatus::Hydrating => "hydrating".into(),
                    LiveStatus::Live => "live".into(),
                    LiveStatus::Gone { .. } => "gone".into(),
                    LiveStatus::WaitingForSignIn => "waiting for sign-in".into(),
                    LiveStatus::Retrying { attempt, fault, .. } => {
                        format!("retrying {attempt} {fault:?}")
                    }
                    LiveStatus::Starting => "starting".into(),
                }
            }
            InputKind::Live { values, .. } => format!("{} values", values.len()),
            InputKind::AuthRejected { epoch } => format!("rejected epoch {}", epoch.0),
            InputKind::Auth(AuthInput::DeviceCode(code)) => format!("code {}", code.user_code),
            InputKind::Auth(AuthInput::SignedIn(saved)) => format!("signed in {}", saved.session),
            InputKind::Auth(AuthInput::LoginFailed(failure)) => format!("failed {failure:?}"),
            InputKind::Auth(AuthInput::SaveFailed(error)) => format!("save failed {error:?}"),
            _ => "other".into(),
        }
    }

    async fn next(inbox: &mut mpsc::Receiver<Input>) -> String {
        let input = tokio::time::timeout(Duration::from_secs(5), inbox.recv())
            .await
            .expect("an input within 5 s")
            .expect("the inbox is open");
        said(input)
    }

    async fn expect_inputs(inbox: &mut mpsc::Receiver<Input>, expected: &[&str]) {
        for want in expected {
            assert_eq!(next(inbox).await, *want);
        }
    }

    fn stream_reply(next_offset: &str) -> Reply {
        let value = json!({"type": "text_block_start", "key": format!("k{next_offset}"),
            "value": {"conversation_event_id": "01a27114-cad0-7903-89d0-cd20a6879419"},
            "headers": {"operation": "insert"}});
        Reply::json(200, &json!([value])).header("stream-next-offset", next_offset)
    }

    async fn live(
        script: Vec<Reply>,
    ) -> (
        Log,
        mpsc::Receiver<Input>,
        watch::Sender<Option<Api>>,
        url::Url,
        AbortHandle,
    ) {
        let (origin, log) = serve(script).await;
        let (out, inbox) = mpsc::channel(64);
        let (api, api_rx) = watch::channel(Some(api_at(&origin, Some(&credential("one", 1)))));
        let ctx = FollowerCtx {
            http: reqwest::Client::new(),
            sync_origin: origin.clone(),
            credential: watch::channel(None).1,
            out,
        };
        let task = tokio::spawn(forever(read_live(SESSION.into(), SUB, ctx, api_rx)));
        (log, inbox, api, origin, task.abort_handle())
    }

    fn reads(log: &Log) -> Vec<String> {
        log.lock()
            .unwrap()
            .iter()
            .map(|seen| format!("{} {}", seen.method, seen.target))
            .collect()
    }

    const HYDRATE: &str = "POST /rpc/api/v1/durableStreams/sessions/getOrHydrate";
    fn get(offset: &str) -> String {
        format!("GET /streams/sessions/{SESSION}?offset={offset}&live=long-poll")
    }

    #[tokio::test]
    async fn a_stored_body_loads_when_the_credential_came_before_the_load() {
        // Given object storage holding a document, and an API signed in before the load starts
        let document = "# Review\n\nBody text.\n";
        let (storage, _) = serve(vec![Reply::text(200, document.into())]).await;
        let link = json!({"downloadUrl": format!("{storage}object")});
        let (origin, log) = serve(vec![Reply::json(200, &link)]).await;
        let (_api, api_rx) = watch::channel(Some(api_at(&origin, Some(&credential("one", 1)))));
        let (out, mut inbox) = mpsc::channel(8);
        let key = BodyKey {
            artifact: crate::domain::ArtifactId::parse("019b1c2d-0000-7000-8000-0000000000a1")
                .expect("a uuid"),
            content_hash: sha256_hex(document.as_bytes()),
        };
        tokio::spawn(load_body(
            SUB,
            key,
            ArtifactKind::Markdown,
            BodySource::Remote,
            api_rx,
            out,
        ));
        // Then it asks for the link once and arrives parsed, with no new credential needed
        let input = tokio::time::timeout(Duration::from_secs(5), inbox.recv())
            .await
            .expect("the body within 5 s")
            .expect("the inbox is open");
        assert!(
            matches!(
                input.0,
                InputKind::Body {
                    state: BodyState::Ready(_),
                    ..
                }
            ),
            "the body is ready"
        );
        assert_eq!(reads(&log), ["POST /rpc/api/v1/uploads/downloadUrl"]);
    }

    #[tokio::test]
    async fn a_stored_body_whose_row_holds_an_ohash_still_loads() {
        // Given an imported ticket image, whose row the API stored with an ohash
        let document = "# Review\n";
        let (storage, _) = serve(vec![Reply::text(200, document.into())]).await;
        let link = json!({"downloadUrl": format!("{storage}object")});
        let (origin, _) = serve(vec![Reply::json(200, &link)]).await;
        let (_api, api_rx) = watch::channel(Some(api_at(&origin, Some(&credential("one", 1)))));
        let (out, mut inbox) = mpsc::channel(8);
        let key = BodyKey {
            artifact: "019b1c2d-0000-7000-8000-0000000000a1".into(),
            content_hash: "vVVeLzUPsQ3LPvJk2pL5yQ1mZ0b7zXoYy6d7m0nq3rE".to_owned(),
        };
        // When the body loads, then it is ready
        tokio::spawn(load_body(
            SUB,
            key,
            ArtifactKind::Markdown,
            BodySource::Remote,
            api_rx,
            out,
        ));
        let input = tokio::time::timeout(Duration::from_secs(5), inbox.recv())
            .await
            .expect("the body within 5 s")
            .expect("the inbox is open");
        let InputKind::Body { state, .. } = input.0 else {
            panic!("a body");
        };
        assert!(matches!(state, BodyState::Ready(_)), "{state:?}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_sign_out_that_cannot_delete_the_session_file_says_so() {
        use std::os::unix::fs::PermissionsExt as _;

        // Given a saved session in a directory that no longer allows deletes
        let (origin, _) = serve(vec![Reply::json(200, &json!({}))]).await;
        let home = tempfile::tempdir().unwrap();
        let environment = Environment::scripted(home.path().to_owned());
        let file = SessionFile::of(&environment);
        file.save(&credential("one", 1).saved).unwrap();
        let path = environment.tui_session_path();
        let directory = path.parent().unwrap();
        let allow = |mode| {
            std::fs::set_permissions(directory, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        allow(0o500);
        let origins = Origins {
            api: origin.clone(),
            sync: origin.clone(),
            app: origin,
        };
        let (mut driver, mut inbox) = Driver::new(&environment, origins);
        let (mut auth, _) = crate::auth::Auth::start(file.load());

        // When the user signs out
        for effect in auth.sign_out() {
            driver.run(Cmd(CmdKind::Auth(effect)));
        }
        let input = tokio::time::timeout(Duration::from_secs(5), inbox.recv())
            .await
            .expect("an input within 5 s")
            .expect("the inbox is open");
        allow(0o700);
        let InputKind::Auth(input) = input.0 else {
            panic!("an auth input");
        };
        auth.on_input(input);

        // Then the app does not claim a clean sign-out while the session is still on disk
        assert!(file.load().unwrap().is_some());
        let denied = SessionFileError::Unwritable(std::io::ErrorKind::PermissionDenied);
        assert_eq!(
            auth.state,
            AuthState::SignedOut(SignedOutReason::SessionKept(denied))
        );
    }

    #[tokio::test]
    async fn a_sign_out_deletes_the_session_file_before_the_server_answers() {
        // Given a saved session and a server that never answers
        let (origin, log) = serve(Vec::new()).await;
        let home = tempfile::tempdir().unwrap();
        let environment = Environment::scripted(home.path().to_owned());
        let file = SessionFile::of(&environment);
        file.save(&credential("one", 1).saved).unwrap();
        let origins = Origins {
            api: origin.clone(),
            sync: origin.clone(),
            app: origin,
        };
        let (mut driver, _inbox) = Driver::new(&environment, origins);
        let (mut auth, _) = crate::auth::Auth::start(file.load());
        for effect in auth.sign_out() {
            driver.run(Cmd(CmdKind::Auth(effect)));
        }

        // When the app quits, then it waits for the sign-out no longer than the grace
        let quit = std::time::Instant::now();
        driver.finish_sign_out().await;
        let waited = quit.elapsed();
        assert!(waited >= SIGN_OUT_GRACE, "{waited:?}");
        assert!(waited < SIGN_OUT_GRACE * 2, "{waited:?}");

        // And the server was asked, but the next start is signed out either way
        assert_eq!(log.lock().unwrap().len(), 1);
        assert_eq!(file.load().map(|saved| saved.is_none()), Ok(true));
    }

    #[test]
    fn a_sign_out_before_the_driver_exists_deletes_the_session_file() {
        let home = tempfile::tempdir().unwrap();
        let environment = Environment::scripted(home.path().to_owned());
        let file = SessionFile::of(&environment);
        file.save(&credential("one", 1).saved).unwrap();
        let (mut auth, started) = crate::auth::Auth::start(file.load());
        let waiting = started.into_iter().chain(auth.sign_out());
        Driver::sign_out_unconnected(&environment, waiting.map(|e| Cmd(CmdKind::Auth(e))));
        assert_eq!(file.load().map(|saved| saved.is_none()), Ok(true));
    }

    #[tokio::test]
    async fn quitting_without_a_sign_out_waits_for_nothing() {
        let (origin, _) = serve(Vec::new()).await;
        let home = tempfile::tempdir().unwrap();
        let environment = Environment::scripted(home.path().to_owned());
        let origins = Origins {
            api: origin.clone(),
            sync: origin.clone(),
            app: origin,
        };
        let (mut driver, _inbox) = Driver::new(&environment, origins);
        let quit = std::time::Instant::now();
        driver.finish_sign_out().await;
        assert!(quit.elapsed() < SIGN_OUT_GRACE / 2);
    }

    #[tokio::test]
    async fn a_stream_that_expires_is_hydrated_again_and_read_from_the_start() {
        // Given a stream that answers once, then 404s, then exists again after hydrating
        let (log, mut inbox, _api, _, task) = live(vec![
            hydrated(),
            stream_reply("5"),
            Reply::json(404, &json!({})),
            hydrated(),
            stream_reply("9"),
        ])
        .await;
        expect_inputs(
            &mut inbox,
            &[
                "hydrating",
                "1 values",
                "live",
                "gone",
                "hydrating",
                "1 values",
                "live",
            ],
        )
        .await;
        task.abort();
        assert_eq!(
            reads(&log)[..5],
            [
                HYDRATE.into(),
                get("-1"),
                get("5"),
                HYDRATE.into(),
                get("-1")
            ]
        );
    }

    #[tokio::test]
    async fn an_early_eof_reconnects_from_the_same_offset() {
        let (log, mut inbox, _api, _, task) = live(vec![
            hydrated(),
            stream_reply("5"),
            stream_reply("6").truncated(),
            stream_reply("6"),
        ])
        .await;
        expect_inputs(
            &mut inbox,
            &[
                "hydrating",
                "1 values",
                "live",
                "retrying 1 BodyBroken",
                "1 values",
                "live",
            ],
        )
        .await;
        task.abort();
        assert_eq!(reads(&log)[1..4], [get("-1"), get("5"), get("5")]);
    }

    #[tokio::test]
    async fn a_401_parks_the_reader_until_a_new_credential_then_resumes_where_it_stopped() {
        // Given a stream that refuses epoch 1's credential after one reply
        let (log, mut inbox, api, origin, task) = live(vec![
            hydrated(),
            stream_reply("5"),
            Reply::json(401, &json!({})),
            stream_reply("8"),
        ])
        .await;
        expect_inputs(
            &mut inbox,
            &[
                "hydrating",
                "1 values",
                "live",
                "rejected epoch 1",
                "waiting for sign-in",
            ],
        )
        .await;
        // When the client publishes nothing yet, then the reader stays parked
        api.send_replace(None);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(log.lock().unwrap().len(), 3);
        // When a new credential arrives, then it reads on from offset 5 with it
        api.send_replace(Some(api_at(&origin, Some(&credential("two", 2)))));
        expect_inputs(&mut inbox, &["1 values", "live"]).await;
        task.abort();
        let log = log.lock().unwrap();
        assert_eq!(format!("{} {}", log[3].method, log[3].target), get("5"));
        assert_eq!(log[3].authorization.as_deref(), Some("Bearer two"));
    }

    fn begin(interval_seconds: f64) -> Reply {
        let expires_at = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_millis()
            + 60_000;
        Reply::json(
            200,
            &json!({"deviceCode": "dc", "userCode": "ABCD-EFGH",
                "verificationUriComplete": "https://id.example/activate?code=ABCD-EFGH",
                "intervalSeconds": interval_seconds, "expiresAt": expires_at}),
        )
    }

    async fn login(
        script: Vec<Reply>,
    ) -> (Log, mpsc::Receiver<Input>, SessionFile, tempfile::TempDir) {
        let (origin, log) = serve(script).await;
        let home = tempfile::tempdir().unwrap();
        let file = SessionFile::of(&Environment::scripted(home.path().to_owned()));
        let (out, inbox) = mpsc::channel(64);
        tokio::spawn(device_login(api_at(&origin, None), file.clone(), out));
        (log, inbox, file, home)
    }

    #[tokio::test]
    async fn slow_down_raises_the_interval_for_good_and_the_file_is_saved_before_sign_in() {
        // Given a grant polled every 50 ms that asks to slow to 300 ms, then asks for 10 ms,
        // with an identity provider outage on the way
        let (log, mut inbox, file, _home) = login(vec![
            begin(0.05),
            Reply::json(200, &json!({"status": "slow_down", "intervalSeconds": 0.3})),
            Reply::json(
                503,
                &json!({"defined": true, "code": "IDENTITY_PROVIDER_UNAVAILABLE", "status": 503, "message": "down"}),
            ),
            Reply::json(200, &json!({"status": "slow_down", "intervalSeconds": 0.01})),
            Reply::json(200, &json!({"status": "complete", "result": {
                "session": "ols_new", "expiresAt": 1_900_000_000_000_u64, "idleExpiresAt": 1_800_000_000_000_u64,
                "me": {"administers": false, "role": "member", "user": {"id": "u", "email": "e@x",
                    "displayName": "E", "firstName": null, "lastName": null, "profilePictureUrl": null}}}})),
        ])
        .await;
        // Then the code shows, polling survives the outage, and sign-in follows
        expect_inputs(&mut inbox, &["code ABCD-EFGH"]).await;
        assert_eq!(next(&mut inbox).await, "signed in ols_new");
        // And the session was on disk by the time sign-in was reported
        assert!(
            file.load()
                .unwrap()
                .is_some_and(|saved| &*saved.session == "ols_new")
        );
        // And every poll after the first slow_down waited at least 300 ms, even after 10 ms was asked
        let at: Vec<_> = log.lock().unwrap().iter().map(|seen| seen.at).collect();
        assert_eq!(at.len(), 5);
        for gap in at[2..]
            .iter()
            .zip(&at[1..])
            .map(|(later, earlier)| *later - *earlier)
        {
            assert!(gap >= Duration::from_millis(290), "{gap:?}");
        }
    }

    #[tokio::test]
    async fn a_rejected_login_ends_with_its_reason_and_writes_nothing() {
        let (_log, mut inbox, file, _home) = login(vec![
            begin(0.01),
            Reply::json(200, &json!({"status": "pending"})),
            Reply::json(
                401,
                &json!({"defined": true, "code": "LOGIN_REJECTED", "status": 401,
                    "message": "Login rejected", "data": {"reason": "no_account"}}),
            ),
        ])
        .await;
        expect_inputs(
            &mut inbox,
            &[
                "code ABCD-EFGH",
                r#"failed Rejected { reason: "no_account" }"#,
            ],
        )
        .await;
        assert!(file.load().unwrap().is_none());
    }

    #[tokio::test]
    async fn a_server_is_reached_at_the_origins_its_discovery_document_names() {
        // Given an API on one loopback port and, on another, a base URL whose discovery
        // document names that API as both origins
        let (api, api_log) = serve(vec![begin(5.0)]).await;
        let api = api.origin().ascii_serialization();
        let (base, base_log) = serve(vec![Reply::json(
            200,
            &json!({"apiOrigin": api, "syncOrigin": api, "appOrigin": api,
                "contractHash": crate::discovery::CONTRACT_HASH}),
        )])
        .await;
        let home = tempfile::tempdir().unwrap();
        let server = crate::env::Server::parse(base.as_str()).unwrap();
        let environment = Environment::at(EnvKind::Server(server), home.path().to_owned());
        let Ok((mut driver, mut inbox)) = Driver::connect(&environment).await else {
            panic!("discovery passes");
        };
        assert_eq!(driver.app_origin().as_str(), format!("{api}/"));
        driver.run(Cmd(CmdKind::Auth(AuthEffect::BeginDeviceLogin)));
        // Then discovery was read from the base URL and the grant went to the discovered API
        let code = tokio::time::timeout(Duration::from_secs(5), inbox.recv())
            .await
            .expect("an input within 5 s")
            .expect("the inbox is open");
        assert_eq!(said(code), "code ABCD-EFGH");
        let seen = |log: &Log| {
            log.lock()
                .unwrap()
                .iter()
                .map(|seen| format!("{} {}", seen.method, seen.target))
                .collect::<Vec<_>>()
        };
        assert_eq!(seen(&base_log), ["GET /.well-known/openlayer"]);
        assert_eq!(seen(&api_log)[0], "POST /rpc/api/v1/auth/device/begin");
    }
}
