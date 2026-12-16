//! One task per followed shape. It cannot end on its own: its return type is uninhabited, so
//! the only way it stops is the driver aborting it when the client's wants drop its route.
//! Every failure becomes a [`SyncState`] the client stores and the shell shows.

use std::collections::BTreeSet;
use std::convert::Infallible;
use std::time::Duration;

use reqwest::header::{ACCEPT_ENCODING, HeaderMap};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;
use url::Url;

use super::json_array::{ArraySplitter, SplitError};
use super::rows::{ShapeRow, parse_schema, typed_row};
use super::shape::{Shape, SnapshotBounds};
use super::{
    Delta, DeltaKind, PARTIAL_FLUSH_AFTER, PARTIAL_FLUSH_ROWS, Route, RowRejection, Rows,
    SyncState, primary_key,
};
use crate::auth::{Credential, Epoch};
use crate::client::{Input, InputKind, SubId};
use crate::domain::TxId;
use crate::error::{StopCause, SyncFault};

/// What a follower needs from the driver. Cheap to clone; one per spawn.
#[derive(Clone)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) struct FollowerCtx {
    pub(crate) http: reqwest::Client,
    /// Ends in `/`, so relative paths keep the origin's path prefix.
    pub(crate) sync_origin: Url,
    /// The driver publishes each new credential here; a parked follower wakes on a new epoch.
    pub(crate) credential: watch::Receiver<Option<Credential>>,
    /// Bounded: a slow app loop applies backpressure to followers instead of growing memory.
    pub(crate) out: mpsc::Sender<Input>,
}

pub(crate) const RETRY_FIRST: Duration = Duration::from_millis(500);
pub(crate) const RETRY_MAX: Duration = Duration::from_secs(30);
/// Electric holds a live long-poll about 20 s; leave headroom before calling it broken.
pub(crate) const LONG_POLL_TIMEOUT: Duration = Duration::from_secs(60);

/// How one request ended, decided from the status line before any body is read.
#[derive(Debug, PartialEq, Eq)]
enum Answer {
    /// 200: stream the body through the splitter.
    Body,
    /// 204: nothing new.
    Nothing,
    /// 409: the handle moved; refetch from `-1` with the new handle.
    Refetch,
    /// 401: wait for a credential with a different epoch, then retry the same offset.
    SignedOut,
    /// 404, or 400 on a scoped route: the proxy lacks the route or refuses its id.
    Missing,
    /// 403, 5xx, any other 4xx, transport: back off and retry.
    Retry(SyncFault),
}

/// The failure table of ADR 0010, for one status line.
fn classify(status: u16, scoped: bool) -> Answer {
    match status {
        204 => Answer::Nothing,
        200..=299 => Answer::Body,
        409 => Answer::Refetch,
        401 => Answer::SignedOut,
        404 => Answer::Missing,
        400 if scoped => Answer::Missing,
        status => Answer::Retry(SyncFault::Status { status }),
    }
}

/// Follows `route` until aborted. Generic over the row type the route carries; the driver
/// picks `R` with one exhaustive match on `Route`.
///
/// The protocol loop runs as its own task so a panic in it (a decoder bug) is reported as
/// `Stopped(Panicked)` instead of a reader that silently vanished.
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) async fn follow<R: ShapeRow>(
    route: Route,
    sub: SubId,
    ctx: FollowerCtx,
    wrap: fn(Vec<R>) -> Rows,
) -> Infallible {
    let out = ctx.out.clone();
    let task = tokio::spawn(Follower::new(route, sub, ctx, wrap).run());
    let _abort_with_caller = AbortOnDrop(task.abort_handle());
    let Err(_) = task.await;
    report(&out, sub, SyncState::Stopped(StopCause::Panicked)).await;
    std::future::pending().await
}

struct AbortOnDrop(tokio::task::AbortHandle);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Where the follower is relative to the shape's consistency points, which decides the kind
/// of delta it sends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// Before the first `up-to-date`: `Partial` deltas, then one `UpToDate`.
    FirstLoad,
    /// One `UpToDate` delta per `up-to-date`.
    Live,
    /// After a 409 or `must-refetch`: everything held until one `Replace`.
    Refetching,
}

/// What arrived since the last delta. Rows are kept as shape keys and decoded at the flush,
/// so a row changed twice is decoded once, from its merged raw value.
#[derive(Default)]
struct Pending {
    changed: BTreeSet<String>,
    removed: BTreeSet<String>,
    txids: Vec<TxId>,
    bounds: Option<SnapshotBounds>,
    /// When the oldest row here arrived, for the partial flush timer.
    since: Option<Instant>,
}

impl Pending {
    fn is_empty(&self) -> bool {
        self.changed.is_empty()
            && self.removed.is_empty()
            && self.txids.is_empty()
            && self.bounds.is_none()
    }
}

struct Follower<R: ShapeRow> {
    route: Route,
    sub: SubId,
    http: reqwest::Client,
    credential: watch::Receiver<Option<Credential>>,
    out: mpsc::Sender<Input>,
    wrap: fn(Vec<R>) -> Rows,
    shape: Shape,
    phase: Phase,
    pending: Pending,
    /// Rows sent during the current load, for `Loading { rows }`.
    loaded_rows: usize,
    reported: Option<SyncState>,
    origin: Url,
}

impl<R: ShapeRow> Follower<R> {
    fn new(route: Route, sub: SubId, ctx: FollowerCtx, wrap: fn(Vec<R>) -> Rows) -> Self {
        Self {
            route,
            sub,
            http: ctx.http,
            credential: ctx.credential,
            out: ctx.out,
            wrap,
            shape: Shape::new(),
            phase: Phase::FirstLoad,
            pending: Pending::default(),
            loaded_rows: 0,
            reported: None,
            origin: ctx.sync_origin,
        }
    }

    async fn run(mut self) -> Infallible {
        let Ok(base) = self.origin.join(&self.route.path()) else {
            self.set_state(SyncState::Stopped(StopCause::RouteMissing))
                .await;
            return std::future::pending().await;
        };
        self.set_state(SyncState::Connecting).await;
        let mut retry = RETRY_FIRST;
        let mut failing: Option<(u32, Instant)> = None;
        let mut rejected = None;
        loop {
            let credential = self.signed_in(rejected.take()).await;
            match self.request(&base, &credential).await {
                Ok(Some(epoch)) => rejected = Some(epoch),
                Ok(None) => {
                    retry = RETRY_FIRST;
                    failing = None;
                }
                Err(fault) => {
                    let (attempt, since) = failing.map_or((1, Instant::now()), |(a, s)| (a + 1, s));
                    failing = Some((attempt, since));
                    self.set_state(SyncState::Retrying {
                        attempt,
                        since: since.into_std(),
                        fault,
                    })
                    .await;
                    tokio::time::sleep(retry).await;
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    }

    /// One request at the shape's position. `Ok(Some(epoch))` is a 401 for that credential.
    async fn request(
        &mut self,
        base: &Url,
        credential: &Credential,
    ) -> Result<Option<Epoch>, SyncFault> {
        let mut url = base.clone();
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
            .http
            .get(url)
            .bearer_auth(&*credential.saved.session)
            // reqwest's gzip feature adds this too; it is set here so no client config drops it.
            .header(ACCEPT_ENCODING, "gzip")
            .timeout(LONG_POLL_TIMEOUT)
            .send()
            .await
            .map_err(|_| SyncFault::Unreachable)?;
        match classify(response.status().as_u16(), !self.route.is_home()) {
            Answer::Body => {
                self.set_state(self.steady()).await;
                self.stream_body(response).await?;
            }
            Answer::Nothing => self.set_state(self.steady()).await,
            Answer::Refetch => {
                self.shape
                    .reset(header(response.headers(), "electric-handle"));
                self.enter_refetch().await;
            }
            Answer::SignedOut => {
                let epoch = credential.epoch;
                let _ = self
                    .out
                    .send(Input(InputKind::AuthRejected { epoch }))
                    .await;
                return Ok(Some(epoch));
            }
            Answer::Missing => {
                self.set_state(SyncState::Stopped(StopCause::RouteMissing))
                    .await;
                return std::future::pending().await;
            }
            Answer::Retry(fault) => return Err(fault),
        }
        Ok(None)
    }

    /// The current credential, once there is one other than `rejected`. Reports
    /// `WaitingForSignIn` while there is none; the offset is kept, so it resumes in place.
    async fn signed_in(&mut self, rejected: Option<Epoch>) -> Credential {
        loop {
            let current = self.credential.borrow_and_update().clone();
            if let Some(credential) = current.filter(|c| Some(c.epoch) != rejected) {
                return credential;
            }
            self.set_state(SyncState::WaitingForSignIn).await;
            if self.credential.changed().await.is_err() {
                // The driver is gone; it aborts this task next.
                return std::future::pending().await;
            }
        }
    }

    /// The state a successful answer returns to, from where the shape is.
    fn steady(&self) -> SyncState {
        match self.phase {
            Phase::FirstLoad => SyncState::Loading {
                rows: self.loaded_rows,
            },
            Phase::Live => SyncState::Live,
            Phase::Refetching => SyncState::Resyncing,
        }
    }

    async fn enter_refetch(&mut self) {
        self.pending = Pending::default();
        self.phase = Phase::Refetching;
        self.loaded_rows = 0;
        self.set_state(SyncState::Resyncing).await;
    }

    /// Reads one 200 body as it streams. During a first load, flushes a `Partial` delta every
    /// `PARTIAL_FLUSH_ROWS` rows or `PARTIAL_FLUSH_AFTER`; afterwards, one `UpToDate` delta per
    /// `up-to-date` control; after a refetch, one `Replace` delta at the next `up-to-date`.
    ///
    /// A row that fails `R::decode` becomes a `RowRejection` in the delta; its previous typed
    /// version, if any, stays in the store. A bad `electric-schema` header is
    /// `SyncFault::Schema` and retries; it never stops the follower.
    async fn stream_body(&mut self, mut response: reqwest::Response) -> Result<(), SyncFault> {
        let headers = response.headers();
        if let Some(schema) = header(headers, "electric-schema") {
            self.shape.schema = parse_schema(&schema).map_err(|_| SyncFault::Schema)?;
        }
        let handle = header(headers, "electric-handle");
        let offset = header(headers, "electric-offset");
        let cursor = header(headers, "electric-cursor");
        let mut splitter = ArraySplitter::default();
        let mut messages = Vec::new();
        loop {
            let deadline = match (self.phase, self.pending.since) {
                (Phase::FirstLoad, Some(since)) => Some(since + PARTIAL_FLUSH_AFTER),
                _ => None,
            };
            let chunk = match deadline {
                Some(deadline) => {
                    if let Ok(chunk) = tokio::time::timeout_at(deadline, response.chunk()).await {
                        chunk
                    } else {
                        self.flush(DeltaKind::Partial, Instant::now()).await;
                        continue;
                    }
                }
                None => response.chunk().await,
            };
            let Some(chunk) = chunk.map_err(|_| SyncFault::BodyBroken)? else {
                break;
            };
            let arrived = Instant::now();
            let mut malformed = false;
            splitter
                .feed(&chunk, |bytes| match serde_json::from_slice(bytes) {
                    Ok(message) => messages.push(message),
                    Err(_) => malformed = true,
                })
                .map_err(|_| SyncFault::Malformed)?;
            if malformed {
                return Err(SyncFault::Malformed);
            }
            for message in messages.drain(..) {
                let batch = self.shape.apply_messages(vec![message], handle.clone());
                if batch.must_refetch {
                    // The shape restarted on the new handle; the rest of this body is stale.
                    self.enter_refetch().await;
                    return Ok(());
                }
                let pending = &mut self.pending;
                pending.since.get_or_insert(arrived);
                for key in batch.changed {
                    pending.removed.remove(&key);
                    pending.changed.insert(key);
                }
                for key in batch.removed {
                    pending.changed.remove(&key);
                    pending.removed.insert(key);
                }
                pending.txids.extend(batch.txids.into_iter().map(TxId));
                if let Some(bounds) = batch.snapshots.into_iter().next_back() {
                    pending.bounds = Some(bounds);
                }
                if batch.up_to_date {
                    self.up_to_date(arrived).await;
                } else if self.phase == Phase::FirstLoad
                    && self.pending.changed.len() >= PARTIAL_FLUSH_ROWS
                {
                    self.flush(DeltaKind::Partial, arrived).await;
                }
            }
        }
        splitter.finish().map_err(|error| match error {
            SplitError::Truncated => SyncFault::BodyBroken,
            SplitError::NotAnArray => SyncFault::Malformed,
        })?;
        if self.phase == Phase::FirstLoad && !self.pending.is_empty() {
            self.flush(DeltaKind::Partial, Instant::now()).await;
        }
        if let Some(offset) = offset {
            self.shape.offset = offset;
        }
        if handle.is_some() {
            self.shape.handle = handle;
        }
        if cursor.is_some() {
            self.shape.cursor = cursor;
        }
        Ok(())
    }

    async fn up_to_date(&mut self, arrived: Instant) {
        let kind = match self.phase {
            Phase::Refetching => DeltaKind::Replace,
            Phase::FirstLoad | Phase::Live => DeltaKind::UpToDate,
        };
        // A live poll that only says "still up to date" changes nothing worth a delta.
        if self.phase != Phase::Live || !self.pending.is_empty() {
            self.flush(kind, arrived).await;
        }
        self.phase = Phase::Live;
        self.set_state(SyncState::Live).await;
    }

    async fn flush(&mut self, kind: DeltaKind, received_at: Instant) {
        let pending = std::mem::take(&mut self.pending);
        let mut rows = Vec::with_capacity(pending.changed.len());
        let mut rejected = Vec::new();
        for key in pending.changed {
            let Some(raw) = self.shape.row(&key) else {
                continue;
            };
            match R::decode(&typed_row(&self.shape.schema, raw)) {
                Ok(row) => rows.push(row),
                Err(error) => rejected.push(RowRejection {
                    key: primary_key(&key).unwrap_or(&key).to_owned(),
                    error,
                }),
            }
        }
        let removed = pending
            .removed
            .iter()
            .map(|key| primary_key(key).unwrap_or(key).to_owned())
            .collect();
        if kind == DeltaKind::Partial {
            self.loaded_rows += rows.len();
        }
        let delta = Delta {
            kind,
            upserts: (self.wrap)(rows),
            removed,
            txids: pending.txids,
            bounds: pending.bounds,
            rejected,
            received_at: received_at.into_std(),
        };
        let sub = self.sub;
        let _ = self.out.send(Input(InputKind::Shape { sub, delta })).await;
        if kind == DeltaKind::Partial {
            self.set_state(SyncState::Loading {
                rows: self.loaded_rows,
            })
            .await;
        }
    }

    /// Reports `state` unless it is the one last reported.
    async fn set_state(&mut self, state: SyncState) {
        if self.reported.as_ref() != Some(&state) {
            self.reported = Some(state.clone());
            report(&self.out, self.sub, state).await;
        }
    }
}

fn header(headers: &HeaderMap, name: &str) -> Option<String> {
    Some(headers.get(name)?.to_str().ok()?.to_owned())
}

/// Reported on every state change, deduplicated by the follower. Waits for room in the
/// bounded inbox: a state report is never dropped.
pub(crate) async fn report(out: &mpsc::Sender<Input>, sub: SubId, state: SyncState) {
    let _ = out.send(Input(InputKind::ShapeState { sub, state })).await;
}

#[cfg(test)]
#[path = "follower_tests.rs"]
#[allow(
    clippy::disallowed_macros,
    reason = "test fixtures build rows and wire values as JSON"
)]
mod tests;
