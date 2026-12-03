import { type DaemonSyncAuth, loadDaemonRunsSession, lockSessionRow, type SessionRow } from '@openlayer/db/authz'
import { Clock, Effect } from 'effect'

import type { PostgresTransaction } from '../../effects/services/postgres/postgres-db.service'

/**
 * The Effect form of `lockSessionDaemonRuns`. It runs the lock through `tx.query` so the lock keeps its
 * own query log line and span with the SQL text.
 */
export const lockSessionDaemonRunsEffect = <TColumn extends keyof SessionRow>(
	tx: PostgresTransaction,
	sessionId: string,
	auth: DaemonSyncAuth,
	columns: readonly TColumn[],
) =>
	Effect.gen(function* () {
		const [session] = yield* tx.query(lockSessionRow(tx.client, sessionId, columns))
		if (!session) return null
		const nowMillis = yield* Clock.currentTimeMillis
		const runsSession = yield* tx.run(() => loadDaemonRunsSession(tx.client, sessionId, auth, nowMillis))
		return runsSession ? (session as Pick<SessionRow, TColumn>) : null
	})
