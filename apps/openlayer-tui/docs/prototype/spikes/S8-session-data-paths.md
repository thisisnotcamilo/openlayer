ISSUES

# S8 - session data paths

- Question: what raw data paths does a non-web client need to show and drive an openlayer session, and can the existing Rust core (`packages/openlayer-client-rs`) reach them?
- Answer: partly. Every path is plain HTTP with the same bearer credential the core already sends, so nothing blocks a Rust client in principle. But the core reaches only one of them today (`sessions.v2.continue`). A session view needs three more Electric shapes (sessions, conversation events, queued messages, plus approvals to answer prompts), four more API procedures (interrupt, queued-message update, delete, and send-now), and optionally a durable-streams reader for live token text. The conversation events shape is the hard part. No per-session route exists, so the TUI would download every conversation event the user can see. That is 84 MB of rows on the local devstack.
- Repo state read: branch `tui-artifact-viewer` at `bfc35ba`. All `path:line` citations are at this commit.
- Method: I read the source directly. I also ran read-only queries against the local devstack Postgres for the volume figures in section 6. I did not run a client against the durable streams server, so the stream wire details come from reading the code, not from observed traffic.

## 1. Tables

- **`sessions`** (`packages/db/src/tables/sessions.ts:46-200`). One row per agent run on one host.
  - `task_id` is nullable with `ON DELETE SET NULL` (`:54`), so a session can exist without a task.
  - `status` is a text column (`:98`) holding one of 13 values (`packages/schemas/src/effect/session/session-status.ts:7-21`): `ready_for_launch`, `waiting_for_workspace`, `draft`, `launching`, `running`, `failed`, `ready_for_input`, `needs_approval`, `waiting_for_usage_limit`, `interrupt_requested`, `interrupted`, `resuming`, `lost`. The daemon-active subset is at `sessions.ts:30-36`.
  - Other fields the session header needs: `title`, `model`, `resolved_model`, `effort`, `fast_mode`, `permissions_mode`, `context_window_tokens` and `context_window_limit`, `total_cost_usd`, `is_compacting`, `error_message`, `error_reason`, `num_events`, `last_activity_at` (`:76-168`).
- **`conversation_events`** (`packages/db/src/tables/conversation-events.ts:12-96`). This is the persisted conversation, one row per content block.
  - `event_type` is `message | tool_call | tool_result | thinking | system`, and `role` is `user | assistant | system` (`:32-34`).
  - A tool call and its result are two rows. `tool_call_id` on the call matches `tool_result_for_id` on the result (`:38-48`). `parent_tool_use_id` nests subagent rows under their Agent call (`:44`).
  - `approval_status` and `approval_id` (`:50-52`) point at the `approvals` row. The web reads approval state from the `approvals` table, keyed by `tool_use_id` (`apps/openlayer-ui/src/hooks/useSessionEvents.ts:63-71`).
  - `user_id` and `user_name` (`:54-56`) mark who sent a user message in a multiplayer session.
  - Ordering: `id` is a UUIDv7, but the web sorts by `created_at`, because forks copy old events with their original timestamps (`useSessionEvents.ts:95-108`).
- **`queued_messages`** (`packages/db/src/tables/queued-messages.ts:10-43`). `status` is `pending | delivered` (`:26`), plus `deliver_on_interrupt` (`:27`). The web shows only `pending` rows (`apps/openlayer-ui/src/hooks/useSessionQueuedMessages.ts:9-18`).
- **`approvals`** (`packages/db/src/tables/approvals.ts`). These are tool permission prompts, with `session_id`, `tool_use_id`, and `status` `pending | approved | denied`. A session in `needs_approval` waits on one of these.
- **`fold_session_events`** (`packages/db/src/tables/fold-session-events.ts:14-33`). This is a raw per-session event log for "fold" runs. It is written and read only through the daemon contract (`foldSessionEvents.append` and `foldSessionEvents.list`, `contracts/openlayer-api-contract/src/contract-router.ts:596-599`). No Electric route and no UI code read it. It is not a client read path. (Inferred from a grep that found no UI or proxy reference.)
- **Artifacts are task-scoped, not session-scoped.**
  - `artifacts` has `task_id` and `task_slug` and no session column (`packages/db/src/tables/artifacts.ts:21-23`). It is unique on `(task_id, file_name)` (`:66`).
  - The only session link is `artifact_operations_log.session_id` (`packages/db/src/tables/artifact-operations-log.ts:23`), with the raw tool input in `operation_contents` (`:36`). No Electric route syncs that table (`apps/openlayer-electric-proxy/src/routes/v2.ts:41-56`), so a client cannot read it.
  - The daemon installs its artifact sync hooks only when the session has a task (`apps/openlayer-daemon/src/effects/services/claude-sessions/prepare-claude-session.ts:216-243`). A standalone session therefore produces no artifacts.

## 2. How the web reads the conversation

The web uses two sources. Electric is the source of truth. The durable stream only adds the text that is still being typed.

- **Electric shapes (persisted rows).**
  - `useSessionDetailData` runs live queries over four collections, each filtered by `session_id`: sessions, events, approvals, and queued messages (`apps/openlayer-ui/src/hooks/session-detail/useSessionDetailData.ts:13-52`).
  - The events collection reads the `/v2/events` shape (`apps/openlayer-ui/src/collections/electric/conversation-events.ts:8-16`). It is `syncMode: 'on-demand'` (`packages/sync/src/electric-collection.ts:101`), so the session filter travels as an Electric subset.
  - The proxy route is `/v2/events`, with the where clause `rowsVisibleToUser(conversationEvents)` (`apps/openlayer-electric-proxy/src/routes/v2.ts:44`, `:57-62`). That rule is a subquery over visible sessions (`packages/db/src/authz.ts:360-365`, `:415`). The same goes for `/v2/queued-messages` and `/v2/approvals` (`authz.ts:419-420`).
  - Follow-up ticket 1 (`apps/openlayer-tui/docs/architecture.md:133`) found that subset filters are ignored on subquery shapes. If that holds here, the web downloads every visible conversation event, not one session's. (Inferred: I did not measure the web's `/v2/events` traffic.)
- **Durable stream (live deltas).**
  - `StreamingRowsContainer` opens a `StreamDB` per session (`apps/openlayer-ui/src/components/conversation-stream/StreamingRowsContainer.tsx:74`). It renders only in-progress text and thinking blocks, and it hides a block once the Electric row with the same `conversation_event_id` has arrived (`:111-130`).
  - URL: `${SYNC_ORIGIN}/streams/sessions/<sessionId>`, read in `live: 'sse'` mode with the authorized fetch (`apps/openlayer-ui/src/hooks/useStreamDB.ts:45-54`). The electric proxy mounts it at `/streams` (`apps/openlayer-electric-proxy/src/server.ts:63`) and forwards to `${DURABLE_STREAMS_ORIGIN}/v1/stream/sessions/<id>` (`apps/openlayer-electric-proxy/src/routes/streams.ts:56-79`).
  - Auth: the same `createAuthMiddleware` as the shape routes (`streams.ts:54`). A user may `GET` or `HEAD` a stream if `canReadSession`. Only a daemon may write (`streams.ts:29-44`, `:62-65`). The Rust core already sends a bearer through this middleware for shapes, so a bearer read should work. (Inferred: not tried.)
  - Before reading, the web calls `durableStreams.sessions.getOrHydrate` (`useStreamDB.ts:63-66`). It retries on `NOT_FOUND` up to 10 times (`:20-22`, `:87-88`). Hydration creates a missing stream and replays every persisted `conversation_events` row into it as `conversation_event` messages with `message_seq: -1` (`apps/openlayer-api/src/effects/services/durable-streams/streams.ts:227-316`).
  - Lifetime: streams are created with `ttlSeconds: 3600` (`packages/streams/src/config.ts:1-4`, `streams.ts:131`). `useStreamLiveness` probes with `HEAD` every 30 s and rebuilds the `StreamDB` on a 404 (`apps/openlayer-ui/src/hooks/useStreamLiveness.ts:11-12`, `:72-78`). Its comment says a stream only dies when the durable-streams server restarts (`:11`).
- **Stream wire format.**
  - Content type `application/json` (`packages/streams/src/config.ts:2`). Each appended value is a Durable State change: `{type, key, value, headers: {operation, timestamp}}` (`apps/openlayer-daemon/src/effects/services/stream-producer/stream-producer.service.ts:65-74`). `operation` is `insert`, or `delete` for blocks the daemon discards (`:76-87`, `:316-322`).
  - The nine `value` types are in `packages/streams/src/events.ts:81-91`: `conversation_event` (a full row copy, `:10-36`), `message_start` and `message_stop`, `text_block_start`, `text_delta`, `text_block_stop`, and the three thinking equivalents. Every value carries `id`, `session_id`, `message_seq`, and `timestamp` (`:3-8`). Block events add `block_seq`, deltas add `delta_seq`, and all block events carry the `conversation_event_id` the persisted row will use (`:41-79`).
  - Resume and offset: the protocol uses an opaque `offset` query parameter, `live=long-poll` or `live=sse`, and a `cursor` echo. Responses return `Stream-Next-Offset`, `Stream-Cursor`, and `Stream-Up-To-Date` headers. In SSE mode, `event: control` frames carry `streamNextOffset`, `streamCursor`, and `upToDate` (`@durable-streams/client` 0.2.7, `src/constants.ts:12-27`, `:91-122`; `src/sse.ts:5-6`). The proxy re-exposes these headers (`apps/openlayer-electric-proxy/src/lib/effect/durable-streams-proxy.service.ts:26-27`). An empty stream reports offset `0000000000000000_0000000000000000` (`streams.ts:108`). That the catch-up read returns a JSON array of the appended values is inferred from the JSON mode of the protocol, not observed.
- **Which one is the source of truth.** The database is. Stream writes are best effort: the first failed append stops streaming for the rest of the run, while events are still persisted (`stream-producer.service.ts:135-157`; `apps/openlayer-daemon/src/effects/services/stream-producer/durable-stream-writer.ts:100-106`). A rehydrated stream holds only the persisted rows, with no deltas. The web itself treats a persisted row as the winner over a stream block.

## 3. Procedures the session composer calls

All of these are in the **API contract** (`OpenlayerApiContract`, `contracts/openlayer-api-contract/src/contract-router.ts:236`), not the daemon contract (`:542`). Every write returns a Postgres `transactionId`, and the web confirms it with `awaitTxId` on a specific Electric collection (`apps/openlayer-ui/src/components/providers/SyncProvider.tsx:755-860`). The timeout is `AWAIT_TX_TIMEOUT`.

| Action | Procedure | Contract file | What the server writes | How the web confirms |
|---|---|---|---|---|
| Send, queue, interrupt and send | `sessions.v2.continue` with `intent: send / queue / interrupt_and_send` | `api/sessions/v2/continue.ts:5-25` | See below | `queued` result: queued-messages shape. `continued` result: sessions shape. Never both (`apps/openlayer-ui/src/actions/sessions.ts:819-826`) |
| Interrupt | `sessions.interrupt` | `api/sessions/interrupt.ts:5-16` | Session status | Sessions shape (`actions/sessions.ts:427-428`) |
| Edit a queued message | `sessions.queuedMessages.update` | `api/sessions/queued-messages.ts:19-38` | The row; error `QUEUED_MESSAGE_UPDATE_FAILED` if already delivered | Queued-messages shape (`actions/sessions.ts:844-856`) |
| Remove a queued message | `sessions.queuedMessages.delete` | `api/sessions/queued-messages.ts:5-17` | The row | Queued-messages shape (`actions/sessions.ts:858-867`) |
| Send a queued message now | `sessions.queuedMessages.sendNow` | `api/sessions/queued-messages.ts:40-58` | Error `QUEUED_MESSAGE_SEND_FAILED` (409) if already delivered | Both the sessions and queued-messages shapes (`actions/sessions.ts:104-116`) |
| Answer a tool approval | `approvals.resolve` | `api/approvals/resolve.ts:6-20` | The approval row | Approvals shape (`apps/openlayer-ui/src/actions/approvals.ts:28-31`) |
| Model, effort, fast mode, permissions | `sessions.update` | `contract-router.ts:348` | The session row | Sessions shape (`actions/sessions.ts:317-430`) |
| Open the live stream | `durableStreams.sessions.getOrHydrate` | `api/durable-streams/sessions/get-or-hydrate.ts:5-21` | Creates or fills the stream | None (no txid) |

- **What `continue` does** (`apps/openlayer-api/src/orpc/api/sessions/v2/continue.ts`):
  - `interrupt_and_send` on an active session inserts a queued message and sets the status to `interrupt_requested`. It returns `continued` (`:83-112`).
  - `queue`, or `send` on an active session, only inserts a pending queued message. It returns `queued` (`:115-137`). So `send` while the agent works is the same as `queue`.
  - `send` on an idle session drains the pending queue (all of it, or one message, per the user's `prefer_batch_queue_delivery`), marks those rows delivered, inserts one user `conversation_events` row per message, and sets the status to `resuming`, all in one transaction. It returns `continued` (`:140-251`).
- **Client ids.** `messageId` and `eventId` are client UUIDs (`continue.ts:5-14`). The web inserts an optimistic row under the same id, so the synced row replaces it instead of duplicating it (`actions/sessions.ts:766-808`).
- **Where the composer calls these.** `ContinueSessionInput` wires `onQueue` to `continueV2` with `intent: 'queue'` (`apps/openlayer-ui/src/components/ContinueSessionInput.tsx:1722-1731`) and `onInterrupt` to the send controls (`:1721`). `useSessionSendControls` sends `intent: 'send'` (`apps/openlayer-ui/src/hooks/session-detail/useSessionSendControls.ts:159`) and `interrupt_and_send` (`:29-51`). `SessionQueuedMessages` calls update and delete (`apps/openlayer-ui/src/components/session-detail/SessionQueuedMessages.tsx:73-77`). `SessionPromptArea` is only the layout that holds the two (`apps/openlayer-ui/src/components/session-detail/SessionPromptArea.tsx:1-32`).
- **A queued message can show twice.** Delivery writes the event and flips the queued row in one transaction, but the two tables sync on separate shapes. The web hides a pending queued message once an event with the same id exists (`useSessionQueuedMessages.ts:20-39`). The TUI must do the same.

## 4. Where the daemon writes events and artifacts

- **Persisted events.** For a Claude session, `persistClaudeMessage` turns each content block of an SDK `assistant` or `user` message into one `sessions.events.create` call on the **daemon contract** (`apps/openlayer-daemon/src/effects/services/claude-sessions/workflows/process-events.ts:350-404`, `:630-646`; `contract-router.ts:557-559`). After each create succeeds, it publishes the same row to the stream as a `conversation_event` (`process-events.ts:351-354`).
- **Live deltas.** SDK `stream_event` messages go to `publishPartialEvent` (`process-events.ts:686-689`). The stream producer emits `message_start`, block start, deltas, and block stop (`stream-producer.service.ts:228-307`). The writer is an `IdempotentProducer` with `lingerMs: 50` and `maxInFlight: 1` (`durable-stream-writer.ts:126-129`). So deltas reach the server in HTTP batches about every 50 ms, but each delta is still its own stream message.
- **Artifacts.** A `PostToolUse` hook uploads the file through `artifacts.upsert` on the daemon contract (`apps/openlayer-daemon/src/agents/claudecode/hooks/artifact-sync-hook.ts:56`, `:115`; read hook `artifact-read-sync-hook.ts:46`, `:187-193`; `apps/openlayer-daemon/src/lib/sync-service.ts:92-98`). The upsert takes an optional `sessionId` and the raw tool input for the operations log (`contracts/openlayer-api-contract/src/daemon/artifacts/upsert.ts:16-26`), and returns `artifactId` and `transactionId` (`:33-37`). The hook then returns `additionalContext: "Artifact synced to cloud. Permalink: <app>/artifacts/<id>"` to the agent (`apps/openlayer-daemon/src/agents/claudecode/hooks/artifact-url.ts:13-15`).
- **Ordering** (inferred from Claude Agent SDK behavior, not traced at runtime):
  1. The `tool_call` row is committed when the assistant message arrives, before the tool runs.
  2. The tool runs, then the `PostToolUse` hook awaits the artifact upsert, so the artifact row commits.
  3. The SDK then emits the `user` message with the `tool_result`, and that row commits.

  So in Postgres, the artifact commits after the `tool_call` and before the `tool_result`. A client sees them on two different shapes (task artifacts and conversation events), so it may receive them in either order.
- **No id link from an event to an artifact.** Neither `conversation_events` nor the stream schema has an artifact column. The web links them by file name. It parses `file_path` from `tool_input_json` on Write, Edit, MultiEdit, and apply-patch calls, takes the last path segment, and matches `artifacts.file_name` (`apps/openlayer-ui/src/utils/sidebar-transforms.ts:244-313`, `:326-353`). Messages may also mention artifacts in `task-artifact` fenced blocks by path (`prepare-claude-session.ts:271-276`). The permalink with the artifact id goes only to the agent, as hook context. Whether it also lands in `tool_result_content` is not checked.

## 5. What the Rust core covers

| Need | Core today | Gap |
|---|---|---|
| Origins and login | `Environment` with `api_origin` and `sync_origin` (`packages/openlayer-client-rs/src/environment.rs:17-20`); the CLI bearer `Credential` (`:102-106`) | None. The stream lives on `sync_origin` under `/streams/`. |
| Session row and status | None. `ShapeSpec` has only `TaskArtifacts` and `TaskArtifactComments` (`src/sync/mod.rs:26-43`) | Add a sessions shape. `/v2/sessions` is also a subquery shape (`authz.ts:414`, `:343-345`), so it carries the subset risk. But session rows are few (230 locally). |
| Conversation rows | None | Add `ShapeSpec::ConversationEvents`. Only `/v2/events` exists, so you either download everything visible or add a server route such as `/v2/sessions/:id/events`, the way ADR-17 added the per-task comments route. Fallback without live updates: `sessions.events.list` (limit 1000 with offset paging, `contracts/openlayer-api-contract/src/api/sessions/events/list.ts:6-14`). |
| Queued messages, approvals | None | Same as above: `/v2/queued-messages` and `/v2/approvals`, subquery shapes. |
| Shape follower, txid wait | `Follower` with live long-poll, must-refetch, and `await_txid` (`src/sync/mod.rs:94-116`, `:269-300`) | Reusable as is. Each new shape needs a `ShapeRow` decoder in `src/sync/rows.rs`. |
| Send and queue | `ApiClient::deliver_feedback` calls `sessions.v2.continue` with client ids (`src/api.rs:219-249`) | It handles `send` and `queue` only (`DeliveryIntent`, `src/api.rs:30-35`); `interrupt_and_send` is missing. It folds `Queued` and `Continued` into one `Delivery::Accepted` (`src/api.rs:243-247`), which loses the information the web uses to pick the confirming shape. The shell treats acceptance as confirmation and awaits no txid (`apps/openlayer-tui/src/event_loop.rs:420-422`), which contradicts `architecture.md:52` and `:65`. |
| Interrupt, queued-message edits, approvals, settings | None. The generated client covers only the 8 operations in `OPERATIONS` (`packages/openlayer-client-rs/codegen/generate-openapi.ts:11-20`) | Add `sessions.interrupt`, `sessions.queuedMessages.update`, `.delete`, `.sendNow`, `approvals.resolve`, `sessions.update`, and `durableStreams.sessions.getOrHydrate` to `OPERATIONS` and regenerate. The drift check then covers them. |
| Which session to show | `latest_session` picks the newest session id of the task (`src/api.rs:99-112`), marked as a shortcut | A session view needs the task's sessions from a shape, not a one-shot list. |
| Live token text | None. No durable-streams client exists in Rust. | A reader for `GET /streams/sessions/<id>?offset=..&live=long-poll` with JSON-array bodies and offset headers is similar in size to the shape follower. It also needs `getOrHydrate` first, the 404 rebuild, and `delete` operations. |

## 6. Expected data volume

- **Chunking.** Persisted rows are whole content blocks: one text block, one thinking block, one tool call, or one tool result per row (`process-events.ts:356-404`). Token deltas exist only on the stream, one message per SDK `content_block_delta` (`apps/openlayer-daemon/src/agents/claudecode/stream-event-handler.ts:20-27`). Each delta message repeats a full envelope with 5 ids and counters (`packages/streams/src/events.ts:47-53`). The daemon batches appends every 50 ms (`durable-stream-writer.ts:129`).
- **Measured on the local devstack** (read-only queries, `docker compose exec postgres psql`, on 2026-12-14). Some sessions there are seeded fixtures with exactly 2000 or 10000 events in zero minutes, so I also report only sessions that ran longer than one minute.
  - All rows: 230 sessions, 86,122 events, 84 MB on disk (`pg_column_size`, compressed).
  - By type: `tool_call` 26,027 rows with a 716 B average and a 52 kB maximum; `tool_result` 25,948 rows with a 1,979 B average and a 478 kB maximum; `message` 21,349 rows with a 369 B average; `thinking` 12,798 rows with an 815 B average.
  - Real sessions (139 that ran over a minute): median 197 events and 0.47 MB of text payload (content plus tool input plus tool result, uncompressed). The 90th percentile is 1,177 events and 3.4 MB. The largest is 5.1 MB.
  - Average rate over a session's wall time: about 15 persisted events per minute at the median, 17 at the 90th percentile. This includes idle time, so bursts are higher.
- **Not measured:** delta counts per second on the stream, and the web's actual `/v2/events` download size.
- **What this means for the TUI** (inferred): one session is small, from hundreds of kB to a few MB. All visible events (84 MB compressed here, more as JSON) is far over the 500 ms open budget and a large share of the 400 MB memory budget. The per-session route decides whether the session view fits its budgets.

## Risks for the TUI

1. **The events shape has no per-session route.** Without a server change, opening one session downloads every visible event. The same holds for queued messages and approvals, though those are small. This repeats follow-up ticket 1 at a much larger scale.
2. **Two sources must be merged.** Live text comes from the stream and final rows from Electric. The TUI has to hide a stream block once its row arrives (keyed by `conversation_event_id`) and must not show it twice during the gap. The web needed a diagnostic hook for exactly this (`StreamingRowsContainer.tsx:220-411`).
3. **The stream can die quietly.** It has a 1 h TTL, a server restart deletes it, and daemon writes stop after the first failure. The TUI needs the `getOrHydrate` call, a 404 rebuild, and must keep working from Electric alone.
4. **Write confirmation needs the right shape.** `continue` confirms on the sessions shape or the queued-messages shape depending on `kind`, and `sendNow` on both. The core's `Delivery::Accepted` drops `kind`, and the shell confirms nothing today.
5. **Artifact and event order is not guaranteed on the client.** A tool call can name a file whose artifact row has not arrived yet, or the reverse. Linking is by file name only, so the link breaks for files outside `.openlayer/tasks/<slug>/` and for renamed artifacts.
6. **Status is a 13-value text column** with transitional states (`interrupt_requested`, `resuming`, `waiting_for_usage_limit`). The composer enables or disables actions on these states (`ContinueSessionInput.tsx:670`, `:711-760`), so the TUI must mirror the same rules or it will send intents that the server silently queues.
7. **The generated client grows.** Each new procedure adds types to `src/api/generated.rs` (140 kB today) and to the drift check. That is cheap, but each one is an API surface to keep in sync.

## Open questions only the owner can answer

1. May we add `/v2/sessions/:sessionId/events` (and the queued-messages and approvals equivalents) to the electric proxy, as ADR-17 did for comments? Or should the TUI live with the full download, or use API polling?
2. Does the session view need live token text in its first version, or are whole blocks as they persist enough? Whole blocks need no durable-streams client at all.
3. Should a session pane show artifacts only through the task (the existing artifact shapes), or also mark which artifacts this session touched? The second needs either file-name matching like the web, or a new synced view of `artifact_operations_log`.
4. Which intents does the TUI composer offer: send, queue, interrupt, interrupt and send, approvals, and queued-message edits? And do settings changes (model, effort, permissions) belong in scope?
5. Should the existing feedback delivery be fixed now to await the txid on the right shape? That would bring it in line with `architecture.md:52`.

## Not checked

- I did not read a live durable stream or confirm that the electric proxy accepts the CLI bearer on `/streams/`.
- I did not trace the codelayer and fold agents. Their event and artifact ordering may differ from the Claude path in section 4.
- I did not check whether `tool_result_content` contains the artifact permalink from the hook context.
