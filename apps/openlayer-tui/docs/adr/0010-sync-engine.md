# 0010. The sync engine streams deltas into one store, and never awaits a txid

- **Status:** proposed (gate 2).
- **Revises:** prototype ADR-03 (reads from shapes, writes from the API) and ADR-36 (scoped routes). Replaces the prototype's `SyncClient`, `ShapeHandle` and `await_txid`.
- **Carries over:** `sync/shape.rs` (the Electric state machine) and `sync/rows.rs` (decoders).

## Decision

One `Route` enum is the single list of shapes: `Tasks`, `Sessions`, `TaskSessions(TaskId)`, `SessionEvents(SessionId)`, `SessionQueued(SessionId)`, `SessionApprovals(SessionId)`. Exhaustive matches derive each route's path, table and row type.

- **Followers.** The driver runs one task per wanted route. It owns the protocol state (`shape::Shape`, offset, handle, cursor) and returns `Infallible`, so it can only be aborted. Every spawn goes through one wrapper that reports a panic as `StopCause::Panicked`.
- **Streaming.** The response body goes through an incremental JSON array splitter, so decoding overlaps the transfer. Before the first `up-to-date`, the follower sends `Partial` deltas every 400 rows or 40 ms. After it, one delta per `up-to-date`, so live changes stay transactionally whole. After a refetch, the follower holds rows until `up-to-date` and sends one `Replace`, so the screen never flashes empty.
- **The store.** `Client::apply` is the single writer. Each route owns its own table (`Vec<R>` plus an id-to-slot map). Typed rows are moved in, never cloned per change, and views borrow.
- **Failure policy.** One pure function maps each outcome to a behavior:

  | Outcome | Behavior |
  |---|---|
  | 204 | nothing |
  | 409, `must-refetch` | `Resyncing`, then `Replace` |
  | 401 | `WaitingForSignIn`; resume from the same offset when a newer credential epoch exists |
  | 404, 400 on a scoped id | `Stopped`, terminal and drawn |
  | 403, 5xx, other 4xx, transport, early EOF, bad JSON, bad schema header | `Retrying { attempt, since, fault }`, backoff 500 ms to 30 s |
  | one row fails to decode | counted as a `RowRejection`; the previous version stays; the shape stays live |

- **Health is always drawn.** `Retrying` and `Stopped` are separate variants. The status line draws the focused screen's worst health on every frame.
- **Txids.** `TxWindow` keeps the last 512 txids and only the newest `snapshot-end` bounds. A write's confirmation is a predicate the ledger re-checks whenever its route changes ([0011](0011-session-follow-and-writes.md)). No task awaits a txid.
- **Lifecycle by name.** `Client::focus` diffs the wanted routes against the running ones and queues `Start` and `Stop` commands with a fresh `SubId` generation. The store drops any input from a generation it no longer runs.

## Why

Each row in the prototype's defect list maps to one rule above: a bad row froze a shape, "retrying" looked like "dead", the whole body was buffered and every row cloned per publish, the txid log grew forever, and shapes lived as long as some receiver clone. Partial deltas are what let a p90 session show a readable frame before its snapshot finishes ([0005](0005-budgets.md)).

## Measured on devstack

A spike on Electric 1.7.12 through the proxy settled the open question. Every 1,500-event session (4.1 to 4.4 MB of payload) arrived as one 5.7 MB response holding every row and `snapshot-end`, then a 72-byte `up-to-date`. Rows were not in `created_at` order. On loopback the warm response took 22 ms. Over a real link the size dominates: about 0.9 s at 50 Mbit/s uncompressed, about 0.13 s with gzip (arithmetic from the measured 6.9x ratio). So:

- Every shape request sends `accept-encoding: gzip`. This is the largest single win for the session readable budget.
- The splitter stays, because decoding overlaps the transfer. Partial deltas are insurance for sessions above Electric's chunk threshold.
- The transcript sorts on apply, because snapshot order is not display order.

The spike also confirmed that a txid shows up only in `headers.txids` on a shape that was live before the write, and only through `snapshot-end` visibility on a shape first requested after it. The ledger checks both.
