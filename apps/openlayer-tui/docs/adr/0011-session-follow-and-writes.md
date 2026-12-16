# 0011. Session follow: a per-turn fold, a live tail in the store, and one write ledger

- **Status:** accepted (gate 2).
- **Carries over:** the transcript fold (`sessions/transcript.rs`) and its four web goldens; `LiveTextState`.
- **Revises:** prototype ADR-37 (live token text in two stages), ADR-40 (tool approvals answered in the TUI) and ADR-45 (approve all).

## Decision

**Focus.** `Focus::Session(SessionTarget { task, session })` wants `TaskSessions(task)`, `SessionEvents`, `SessionQueued` and `SessionApprovals`, then the live reader once events are live (prototype ADR-44's bandwidth lesson), then Home's shapes once everything focused is live. The task is part of the target, so nothing infers it from artifacts.

**Transcript.** Saved events sit in an `EventLog` sorted by `(created_at, id)`, the web's order. A `TranscriptCache` partitions it into turns at root user messages, keeping a boundary only when no later event references a call before it, so each turn is closed under the fold's joins. Each turn is folded by the carried `fold` on its slice and stored as `Arc<Turn>`. A tail change refolds the last turn. The shell caches wrapped lines per turn by pointer and width. The transcript cursor is an item key, `(created_at, id)`, so it does not move when rows load above it (from candidate 1).

**Live text.** The carried `LiveTextState` lives in the store per followed session and appends in place. The driver's reader returns `Infallible`. It hydrates with bounded `NOT_FOUND` retries matched on the typed error code, long-polls with gzip, sends a HEAD probe every 30 s with a 10 s timeout, re-hydrates on 404, reconnects on early EOF, and parks on 401. Each condition is a `LiveStatus` the health line shows. Deltas are released in `delta_seq` order. A gap stalls the block, and past 1,024 buffered deltas it reports `Gap` and re-hydrates (from candidate 2). A block leaves on handoff (its saved row arrived) or suppression (a newer saved row passed it). At most 64 blocks live.

**The write ledger.** Every write is created by a `Client` method, carries an explicit `SessionTarget`, and lives in one ledger that survives screen changes.

| Write | Ids | Confirmed when | On failure |
|---|---|---|---|
| send, queue, interrupt-and-send | one UUIDv7 minted at compose, sent as both `messageId` and `eventId` | a row with that id is present in `SessionQueued` or `SessionEvents`, or its txid is seen | see below |
| answer an approval | none | the approval row is no longer `pending`; a different decision reports `AnsweredElsewhere` | refused locally when the row is not pending or an answer is in flight, so the never-arriving txid of an already resolved approval cannot hang it |
| interrupt | none | its txid on `TaskSessions(task)` | as below |

A send moves `Posting`, then `Accepted` or `Refused` or `Unresolved`. There is no edge from `Accepted` to a failure. Ten seconds after acceptance it shows `Unconfirmed`, which is display only, and it still confirms when the row arrives.

**The ledger retries only what the server can match.** `continue` is idempotent per message id on `main` (`bd4f57d`, `7ad898d`), so a transport error, 5xx or contract failure on a send or answer reposts the same request up to three times (0.5, 1 and 2 s). An interrupt carries no id, so it is never reposted. After the last attempt the write is `Unresolved` and the ledger watches for row X. Against a server without the idempotent `continue`, a repost can wedge the session, so the production deploy of those commits must precede the TUI's first production write. If the row appears, the send is confirmed. If it does not, the text stays visible on the pending row, and the user can send it again as a new message with a new id. The draft returns to the composer only on a definite refusal before acceptance (a 4xx or `rejected`), and only into the empty composer of the same target. With an approval pending, submitting denies the oldest pending approval with the text as feedback (web rule `submit-with-approval-check`). The quit guard counts every write whose outcome is unknown, from this one ledger, so slice B's feedback writes count with no new code.

## Why

**One id, measured.** A devstack spike sent one UUID as both ids on every `continue` branch. Idle send wrote event X. Queue and send on a running session wrote queued row X. Interrupt-and-send wrote queued row X with `deliver_on_interrupt`. The daemon's drain then inserted the event with id X. One id carries a message from queued to delivered, so the pending row is replaced by its own saved row with no flicker, and row presence settles every branch.

**No automatic retry, measured.** The same spike found that retrying a send after it already succeeded is unsafe. The first call moves an idle session to `resuming`, which counts as active, so the retry queues a second row X. The next drain then fails on `conversation_events_pkey` and rolls back every time, and the session is wedged until someone deletes the row. With fresh ids the same retry would deliver the message twice. Every other retry failed with a 500 on a primary key and wrote nothing. The prototype's retry and the candidates' "retry three times with the same ids" are both wrong. A resend is the user's choice and is a new message.

**Per turn, not per item.** See [0009](0009-crates-and-core-api.md). The measured full-refold cost on a p90 session fits the budgets, and the golden-checked fold stays unchanged. A differential test folds every golden and corpus session whole, by turns, and in shuffled delta splits (from candidates 1 and 2), and expects equal items.

## Open

- **`continue` becomes idempotent server side** (accepted at gate 2). When a `messageId` already exists as a queued row or event, `continue` returns the earlier outcome instead of writing. It lands on `main` as its own commit. The retry rule above depends on it being deployed.
- Is a turn boundary a fold boundary for every web rule (compaction, current turn, agent groups)? The differential test over the corpus decides.
