ISSUES

# S1: Rust shape client through the electric proxy

## Answer

Yes. A small Rust client (reqwest + tokio + serde_json, about 430 lines of library code) can:

- read the artifacts and artifact_comments shapes through `apps/openlayer-electric-proxy` with a user bearer credential,
- follow live mode (offset, handle, cursor, must-refetch),
- wait for a write's txid in the stream.

It does all of this well within the budgets. The verdict is ISSUES, not PASS, because of two gaps outside the client. First, the proxy has no route that narrows comments to one artifact or one task. Second, Electric ignores subset filters on our subquery shapes. Both are listed under "Defects and gaps".

## Code

- Package: `apps/openlayer-tui/spikes/s1-shape-client/` (standalone cargo package with an empty `[workspace]`).
- `src/lib.rs`: the protocol client (`SyncClient`, `Shape`, `ShapeEvent`, `LogMode`, `Subset`, `ohash_string`, `load_session_token`) and 4 unit tests (`cargo test`).
- `src/main.rs`: the commands `snapshot`, `bench-snapshot [N]`, `live [N]`, and `must-refetch`.
- Build: `CARGO_BUILD_JOBS=2 cargo build --release`. Dependencies: anyhow, base64, reqwest 0.12 (rustls, gzip, json), serde, serde_json, sha2, tokio.

## Credential

There is a dev credential for this devstack at `~/.openlayer/openlayer-native-perf-benchmark/session-local.json`. It comes from an earlier `openlayer --local login`. That login used the test-it-locally skill's "Local CLI testing" flow:

- `OPENLAYER_HOME=$HOME/.openlayer/openlayer-<devstack-id>`
- origins taken from `devstack status --json`
- `bun --bun apps/cli/src/index.ts --local login`

The file holds a ledger credential (`ols_` prefix). The client reads it as `{"session": ...}` and sends it as `Authorization: Bearer`. I did not read or use the prod session file. The client's default path is the devstack file; `S1_SESSION_FILE` overrides it. A file with an invalid token gives `Error: credential rejected (401/403): signed out`. That is the 401 path, and it is the same as "signed out".

## Protocol facts (primary sources)

- Proxy shape routes. The client sends only Electric protocol params. The proxy copies the `ELECTRIC_PROTOCOL_QUERY_PARAMS` allowlist and drops everything else, including client `where` and `columns` (`apps/openlayer-electric-proxy/src/routes/electric-origin.ts:8-20`). The allowlist is: `live`, `live_sse`, `handle`, `offset`, `cursor`, `expired_handle`, `log`, `subset__*`, `cache-buster`. Source: `@electric-sql/client` 1.5.28 `src/constants.ts`.
  - Artifacts for one task: `GET /v2/tasks/:taskId/artifacts`, all columns including `content`, filtered server-side by `taskArtifactsVisibleTo` (`routes/v2.ts:96-106`).
  - All visible artifacts: `GET /v2/artifacts`. Metadata without `content`: `GET /v2/artifacts/metadata`, whose columns come from `lib/shape-columns.ts:23` (`routes/v2.ts:55-61`).
  - Comments: only `GET /v2/artifact-comments`, which returns every comment the user can see (`routes/v2.ts:39-53`). No route narrows it by artifact or task.
- The UI uses the v2 routes with TanStack DB `syncMode: 'on-demand'` and `subsetMethod: 'POST'` (`packages/sync/src/electric-collection.ts:59-104`, `apps/openlayer-ui/src/collections/electric/artifacts.ts`, `artifact-comments.ts`). On-demand means `log=changes_only` plus subset snapshots.
- Request loop:
  - Start with `offset=-1`.
  - Read the `electric-handle`, `electric-offset`, and `electric-cursor` headers.
  - Repeat until the body contains the control message `up-to-date`.
  - Then send `live=true&handle=..&offset=..&cursor=..`. That is a long-poll; Electric holds it about 20 s.
  - A body is a JSON array of messages: `{key, value, headers:{operation, txids?, tags?, removed_tags?, active_conditions?}}`, control messages (`up-to-date`, `must-refetch`, `snapshot-end`), and `move-in`/`move-out` events with `patterns`.
  - An update carries only the changed columns plus the primary key.
- Must-refetch: a stale handle gets `409` with body `[{"headers":{"control":"must-refetch"}}]` and the current handle in `electric-handle`. Reproduced with `curl ...?offset=0_0&handle=bogus-123`.
- Subqueries: every user shape `where` here contains subqueries (task ACLs). The server log shows this: `Creating new shape ... where: "(resource_owner_user_id = ... OR task_id IN (SELECT task_id FROM public.task_user_acl ...` (electric container log). As a result, every change carries `tags` (`/`-separated) and `active_conditions` (DNF), and access changes arrive as `move-out`/`move-in`. The client follows `@tanstack/electric-db-collection` 0.4.10 `src/tag-index.ts` and `src/electric.ts` (`processMoveOutEvent`, `rowVisible`).
- Server: `electric-server: ElectricSQL/1.7.12`. The proxy gzips responses (`server.ts:49`).
- content_hash is `ohash` 2.0.12 `hash(content)` (`apps/openlayer-api/src/orpc/daemon/artifacts/upsert.ts:41`). That is `serialize(string) = "'" + s + "'"`, then sha256, then base64url without padding (`ohash/dist/_chunks/is-equal.mjs:2`, `ohash/dist/crypto/node/index.mjs`). The client replicates it in `src/lib.rs:24`. A unit test pins `hash("x")` to the value computed with bun.
- Txid: `POST /rpc/api/v1/comments/create|edit|delete` returns `transactionId` as a string (`contracts/openlayer-api-contract/src/api/comments/create.ts:47-51`). The stream carries `headers.txids: [number]`.

## Existing Rust client

crates.io has one candidate: `electric-sql-client` 0.2.3. It was last published 2024-12-27, has 6 recent downloads, and predates Electric 1.0 (March 2025). It cannot handle `log=changes_only`, subsets, tags, or `move-in`/`move-out`. Rejected; the client is hand-rolled.

## Evidence (commands and output)

All runs are from `apps/openlayer-tui/spikes/s1-shape-client`. Endpoints: proxy `http://localhost:64571`, API `http://localhost:64570`.

Snapshot and content equality (`./target/release/s1-shape-client snapshot`):

```
typical: task rows=2 requests=2 bytes=22346 content_hash=SvSzhjHHVGl-cKSDMEvcbmsWyfn01mQ4ZFEvpvJvqhY computed=SvSzhjHHVGl-cKSDMEvcbmsWyfn01mQ4ZFEvpvJvqhY equal=true
long: task rows=1 requests=2 bytes=368858 content_hash=MwdrVHeaS6yGvkHe0IX4hGDB8oo4FEmYCzQeF__LK3Y computed=MwdrVHeaS6yGvkHe0IX4hGDB8oo4FEmYCzQeF__LK3Y equal=true
huge: task rows=5 requests=2 bytes=1859599 content_hash=TAIVCCMRWzQUTq8zS9LJrf37F9S2m1xGzhfdoCJa67g computed=TAIVCCMRWzQUTq8zS9LJrf37F9S2m1xGzhfdoCJa67g equal=true
comments shape: rows=20 on long artifact=20 requests=2
subset probe /v2/artifacts where id = <nonexistent>: rows=543 (expected 0)
```

These hashes and byte counts equal `select octet_length(content), content_hash from artifacts where id in (...)` run with psql against the dev DB: 22346, 368858, and 1859599 bytes, with the same three hashes. Because the hash covers the exact received bytes, this shows that the bytes received are the bytes in Postgres.

Live updates and txid wait (`./target/release/s1-shape-client live 10`):

```
follower up to date with 20 comments; now in live long-poll
txid 576585 (comment 01a2714b-036d-78e5-a755-632ea0dc4724) seen in stream: 6.2ms after API response, 42.1ms after request start (API call 35.9ms)
live latency lower bound (API response -> change applied): n=10 median=1.8ms max=2.3ms
live latency upper bound (API request start -> change applied): n=10 median=16.6ms max=18.9ms
deleted probe comment 01a2714b-036d-78e5-a755-632ea0dc4724
```

Must-refetch (`./target/release/s1-shape-client must-refetch`):

```
after stale handle: events=[MustRefetch] rows=0 handle=Some("11676274-1797196747999263")
before: rows=1 handle=Some("11676274-...") ; after resync: rows=1 handle=Some("11676274-...")
```

Snapshot timings (`./target/release/s1-shape-client bench-snapshot 5`, second run):

| Artifact | Route | median | max | samples (ms) |
|---|---|---|---|---|
| long (369 KB) | `/v2/tasks/:id/artifacts` (full log) | 10.3 ms | 18.5 ms | 10.0, 10.2, 10.3, 13.7, 18.5 |
| huge (1.86 MB) | `/v2/tasks/:id/artifacts` (full log) | 24.4 ms | 27.9 ms | 24.2, 24.3, 24.4, 25.5, 27.9 |
| long | `/v2/artifacts` subset `id = $1` (UI's on-demand path) | 114.4 ms | 116.6 ms | 113.1 .. 116.6 |
| huge | `/v2/artifacts` subset `id = $1` | 119.7 ms | 120.5 ms | 115.9 .. 120.5 |

The first run gave medians of 15.1 / 31.4 ms (task route) and 141.6 / 145.7 ms (subset), with max 22.0 / 39.7 / 178.5 / 165.6 ms. For cold shapes, the first request that ever created the long and huge task shapes took 53 ms and 103 ms (curl `time_total`; Electric created the shapes at that moment, per its log). The same huge request through Caddy HTTPS (`https://sync.native-perf-benchmark.localhost`) took 21-57 ms with curl.

## Measurement method

- Snapshot time: wall clock (`Instant`) from building a fresh `reqwest::Client` to having the artifact row materialized and its content hash computed and asserted equal to `content_hash`. The window covers the first request through the last request that returns `up-to-date`, plus gzip decode, JSON parse, and row apply. Each sample uses a new client, so it pays TCP setup like a cold TUI start. All runs are against warm Electric shapes on the devstack, over plain HTTP to the proxy port, on a laptop shared with 6 other workers. Cold-shape numbers come from curl and are noted separately.
- Live latency:
  - A follower task syncs the comments shape to up-to-date and then loops on live long-polls.
  - The main task waits 400 ms, so the follower is parked in a held long-poll.
  - It then calls `comments/edit` through the API with a unique marker text.
  - `t_send` is taken before the request and `t_resp` after the response. The commit happens between the two.
  - `t_recv` is taken when `poll()` returns the batch with the marker applied to the row.
  - The true commit-to-applied latency lies between `t_recv - t_resp` (lower bound) and `t_recv - t_send` (upper bound). 10 samples.
- Txid wait: `comments/create` returns `transactionId`. The follower reports each upsert's `headers.txids`, and the time is from the API response to the first batch that contains the txid.
- Budgets: the 100 ms budget starts when the shape delivers, so it is about render. The client's share is the receive-and-apply step, and the upper bound for the whole path from commit to applied row is 19 ms max. The 500 ms budget for opening `long` is met with about 480 ms of headroom on the task route, and about 380 ms on the subset route.

## Proposed core-crate API (sync)

```rust
pub struct Credential(String);                            // ledger session, bearer only
pub fn load_cli_session(env: Env) -> Result<Credential>;  // ~/.openlayer/openlayer/session-<env>.json; OPENLAYER_HOME override

pub struct SyncClient { /* reqwest::Client, sync_origin, credential */ }
impl SyncClient { pub fn new(sync_origin: Url, credential: Credential) -> Result<Self>; }

pub enum LogMode { Full, ChangesOnly(Subset) }
pub struct ShapeSpec { pub path: String, pub mode: LogMode }   // e.g. ShapeSpec::task_artifacts(task_id)

pub enum ShapeEvent { Upserted { key: String, txids: Vec<u64> }, Deleted { key: String }, UpToDate, MustRefetch }
pub enum SyncError { SignedOut, Http(StatusCode, String), Transport(reqwest::Error), Decode(serde_json::Error) }

pub struct Shape { /* handle, offset, cursor, rows, tags */ }
impl Shape {
    pub fn new(spec: ShapeSpec) -> Self;
    pub async fn poll(&mut self, c: &SyncClient) -> Result<Vec<ShapeEvent>, SyncError>;  // one round trip
    pub async fn sync_until_up_to_date(&mut self, c: &SyncClient) -> Result<(), SyncError>;
    pub fn rows(&self) -> impl Iterator<Item = (&str, &Row)>;
}

/// Long-lived driver for the TUI: one tokio task per shape, typed rows out, txid waiters in.
pub struct ShapeHandle<T> { /* watch::Receiver<Arc<Snapshot<T>>>, txid registry */ }
pub fn spawn_shape<T: DeserializeOwned>(c: SyncClient, spec: ShapeSpec) -> ShapeHandle<T>;
impl<T> ShapeHandle<T> {
    pub fn subscribe(&self) -> watch::Receiver<Arc<Snapshot<T>>>;  // the render loop redraws on change
    pub async fn await_txid(&self, txid: u64, timeout: Duration) -> Result<(), TxidTimeout>;
}
pub fn ohash_string(content: &str) -> String;   // matches artifacts.content_hash
```

Typed domain rows (`Artifact`, `ArtifactComment`) should be deserialized from the shape value map. Electric sends `int8` and `bool` as strings or JSON depending on the column, so the core needs a value parser driven by the `electric-schema` header, like the TS `ELECTRIC_ROW_PARSER` (jsonb parsed once). The spike keeps raw `serde_json::Map`.

## Defects and gaps

1. Subset filters are ignored on every v2 shape with a subquery `where` (proxy plus Electric 1.7.12). The same `POST ...?log=changes_only&offset=-1` with body `{"where":"false"}` gives these counts:
   - `/v2/tasks`: 1022 rows
   - `/v2/sessions`: 158
   - `/v2/artifact-comments`: 20
   - `/v2/artifacts`: 503 (543 later)
   - `/v2/hosts`, which has no subquery: 0, which is correct.

   The GET form `subset__where=false` behaves the same way. As a result, "load one artifact by id" through the UI's on-demand path downloads every visible artifact with content: 5.6 MB of JSON, 884 KB gzip, about 115 ms. That is 10x slower than the task route. I did not verify the root cause (Electric itself or proxy forwarding) against Electric directly, because a direct call needs `ELECTRIC_SECRET` from the root `.env`, and the sandbox denied reading it. The same defect probably affects the web UI's artifact and comment collections. I did not verify this in the browser.
2. No narrow comments route. `/v2/artifact-comments` returns all comments visible to the user. Because of defect 1, a subset cannot narrow it either. On a real account, the TUI would download every comment to show one artifact's thread. A `/v2/tasks/:taskId/artifact-comments` route (mirroring `/v2/tasks/:taskId/artifacts`) would fix this.
3. In `changes_only` mode, an update for a row that is not loaded carries only the changed columns, so the client cannot materialize it. The spike drops such updates (`shortcut:` in `src/lib.rs`). This is moot while defect 1 makes subsets return everything, but it matters once subsets work.
4. Move-in/move-out handling follows the TanStack DNF logic and is unit-tested with a synthetic message. No live move-out was produced on the devstack: that would need an ACL revoke, which I did not perform.

## Risks

- Electric protocol drift. Tags, DNF `active_conditions`, and the subset body shape are recent (Electric 1.7.x, client 1.5.x) and have changed between minor releases. The proxy already pins one quirk of 1.7.12 (`lib/effect/electric-proxy.service.ts:27-29`). A hand-rolled Rust client has to track this without the upstream test suite. Mitigation: a contract test in CI that runs the Rust client against the test Electric container.
- Rows are `serde_json::Map` per row, so the huge artifact is held twice: once as JSON text during parse, once as `String`. Peak memory per open huge artifact is a few MB. That is acceptable, but it argues against syncing `/v2/artifacts` with content for the whole account.
- HTTPS through Caddy needs the Caddy local root CA in reqwest (`add_root_certificate`). The spike only used the plain proxy port. curl over HTTPS works (21-57 ms).
- The proxy re-authenticates a held stream every 30 s (`middleware.ts:31`). A revoked credential ends the body. The next request gets 401, which the client surfaces as `SignedOut`. Not exercised live.
- Measurements are from one laptop under load from 6 other workers. They are not representative of prod network RTT. Each long-poll round trip adds one RTT to the live latency.

## Recommendations for the ADR

1. Hand-roll the Electric client in the core crate. Do not use `electric-sql-client` (stale, pre-1.0).
2. Use `/v2/tasks/:taskId/artifacts` (full log mode) for the artifact viewer. It is server-filtered, carries content, opens `long` in about 10-15 ms and `huge` in about 25-31 ms, and needs no subset or `changes_only` logic.
3. Add a proxy route `/v2/tasks/:taskId/artifact-comments`, with the same authz as `taskArtifactsVisibleTo` applied to comments. Do not depend on subsets until defect 1 is fixed or explained. File defect 1 for the web UI as well.
4. Implement must-refetch (409 and the in-body control), cursor echo, and tag/move handling in the first core version. Treat 401/403 as signed out (`SyncError::SignedOut`), since the CLI session has no refresh.
5. Expose writes as an API call followed by `await_txid(txid)` on the affected shape. The spike saw a txid in the stream 6 ms after the API response.
6. Parse values with the `electric-schema` header into typed rows in the core crate. Keep the TUI render loop on a `watch` channel, so a delivered batch becomes a redraw without polling.

## Commit

See the git log on this worktree branch (`feat(openlayer-tui): add S1 shape client spike`).
