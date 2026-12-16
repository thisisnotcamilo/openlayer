//! One task per followed shape. It cannot end on its own: its return type is uninhabited, so
//! the only way it stops is the driver aborting it when the client's wants drop its route.
//! Every failure becomes a [`SyncState`] the client stores and the shell shows.

use std::convert::Infallible;
use std::time::Duration;

use tokio::sync::{mpsc, watch};
use url::Url;

use super::rows::ShapeRow;
use super::shape::Shape;
use super::{Delta, Route, Rows, SyncState};
use crate::auth::Credential;
use crate::client::{Input, SubId};

/// What a follower needs from the driver. Cheap to clone; one per spawn.
#[derive(Clone)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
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

#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) const RETRY_FIRST: Duration = Duration::from_millis(500);
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) const RETRY_MAX: Duration = Duration::from_secs(30);
/// Electric holds a live long-poll about 20 s; leave headroom before calling it broken.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) const LONG_POLL_TIMEOUT: Duration = Duration::from_secs(60);

/// How one request ended, decided from the status line before any body is read.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
enum Answer {
    /// 200: stream the body through the splitter.
    Body,
    /// 204: nothing new.
    Nothing,
    /// 409: the handle moved; refetch from `-1` with the new handle.
    Refetch,
    /// 401: wait for a credential with a different epoch, then retry the same offset.
    SignedOut,
    /// 404: the proxy lacks the route.
    Missing,
    /// 403, 5xx, any other 4xx, transport: back off and retry.
    Retry(crate::error::SyncFault),
}

/// Follows `route` until aborted. Generic over the row type the route carries; the driver
/// picks `R` with one exhaustive match on `Route`.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) async fn follow<R: ShapeRow>(
    route: Route,
    sub: SubId,
    ctx: FollowerCtx,
    wrap: fn(Vec<R>) -> Rows,
) -> Infallible {
    // TODO:
    // let mut shape = Shape::new(); let mut retry = RETRY_FIRST; attempt = 0;
    // loop {
    //   credential = wait until ctx.credential holds Some (report WaitingForSignIn while None)
    //   request {origin}/{route.path()}?offset&handle[&live=true&cursor once up to date],
    //     bearer = credential.saved.session, accept-encoding: gzip (reqwest's gzip feature;
    //     a p90 snapshot is 5.7 MB raw, 6.9x smaller gzipped, ADR 0010), timeout
    //     LONG_POLL_TIMEOUT
    //   match classify(status):
    //     Body => stream_body(&mut shape, response, ...) ; on Err(fault) -> Retry(fault)
    //     Nothing => {}
    //     Refetch => shape.reset(new handle); refetching = true; report Resyncing
    //     SignedOut => send Input::auth_rejected(credential.epoch); report WaitingForSignIn;
    //                  wait for ctx.credential.changed() to an epoch != credential.epoch
    //     Missing => report Stopped(RouteMissing); std::future::pending().await
    //     Retry(fault) => attempt += 1; report Retrying{attempt, since, fault}; sleep(retry);
    //                     retry = min(retry * 2, RETRY_MAX)
    //   a successful response resets retry and attempt.
    // }
    let _ = (route, sub, ctx, wrap, Answer::Nothing, Shape::new());
    todo!()
}

/// Reads one 200 body as it streams. During a first load, flushes a `Partial` delta every
/// `PARTIAL_FLUSH_ROWS` rows or `PARTIAL_FLUSH_AFTER`; afterwards, one `UpToDate` delta per
/// `up-to-date` control; after a refetch, one `Replace` delta at the next `up-to-date`.
///
/// A row that fails `R::decode` becomes a `RowRejection` in the delta; its previous typed
/// version, if any, stays in the store. A bad `electric-schema` header is
/// `SyncFault::Schema` and retries; it never stops the follower.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
async fn stream_body<R: ShapeRow>(
    shape: &mut Shape,
    response: reqwest::Response,
    wrap: fn(Vec<R>) -> Rows,
    sub: SubId,
    out: &mpsc::Sender<Input>,
) -> Result<(), crate::error::SyncFault> {
    // TODO:
    // read electric-schema/offset/cursor/handle headers (schema parse error -> Schema)
    // let mut splitter = ArraySplitter::default();
    // while let Some(chunk) = response.chunk().await (error -> BodyBroken):
    //   splitter.feed(chunk, |bytes| messages.push(serde_json::from_slice(bytes)))  (error -> Malformed)
    //   batch = shape.apply_messages(messages.drain(..), handle)
    //   for key in batch.changed: typed_row + R::decode -> upserts or rejected (primary_key(key))
    //   for key in batch.removed: removed.push(primary_key(key))
    //   txids/bounds accumulate; flush per DeltaKind rules above; send Input::shape(sub, delta)
    // splitter.finish() (Truncated -> BodyBroken), then update offset/cursor/handle.
    let _ = (
        shape,
        response,
        wrap,
        sub,
        out,
        std::marker::PhantomData::<Delta>,
    );
    todo!()
}

/// Reported on every state change, deduplicated by the follower.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) fn report(out: &mpsc::Sender<Input>, sub: SubId, state: SyncState) {
    let _ = (out, sub, state);
    todo!()
}
