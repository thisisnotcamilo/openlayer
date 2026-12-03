import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import {
	OFFLINE_HOST_AFTER_MS,
	reconcileExpiredOfflineHosts,
	type ExpiredHostReconciliationResult,
} from './expired-hosts'
import { reconcileLostSessions, type LostSessionReconciliationResult } from './lost-sessions'
import {
	reconcileStaleDaemons,
	STALE_DAEMON_AFTER_MS,
	type Database,
	type StaleDaemonReconciliationResult,
} from './stale-daemons'

export type DatabaseConnection = {
	db: Database
	close: () => Promise<void>
}

export type SweepResult = {
	success: true
	invocationTime: bigint
	staleDaemonCutoff: bigint
	offlineHostCutoff: bigint
	staleDaemons: StaleDaemonReconciliationResult
	lostSessions: LostSessionReconciliationResult
	expiredOfflineHosts: ExpiredHostReconciliationResult
}

export type SweepOptions = {
	now?: () => number
	createDatabaseConnection?: (databaseUrl: string) => Promise<DatabaseConnection>
	reconcileStaleDaemons?: (db: Database, cutoff: bigint) => Promise<StaleDaemonReconciliationResult>
	reconcileLostSessions?: (db: Database, now: bigint) => Promise<LostSessionReconciliationResult>
	reconcileExpiredOfflineHosts?: (db: Database, cutoff: bigint) => Promise<ExpiredHostReconciliationResult>
	logError?: (error: unknown) => void
	logSummary?: (result: SweepResult) => void
}

export async function createDatabaseConnection(databaseUrl: string): Promise<DatabaseConnection> {
	const client = postgres(databaseUrl, {
		max: 1,
		connect_timeout: 5,
		// The installed Postgres.js types accept milliseconds, not duration strings.
		connection: { statement_timeout: 10_000, lock_timeout: 1_000 },
	})
	return {
		db: drizzle(client),
		close: () => client.end({ timeout: 5 }),
	}
}

export async function runStaleDaemonSweep(databaseUrl: string, options: SweepOptions = {}): Promise<SweepResult> {
	const invocationTime = BigInt((options.now ?? Date.now)())
	const staleDaemonCutoff = invocationTime - BigInt(STALE_DAEMON_AFTER_MS)
	const offlineHostCutoff = invocationTime - BigInt(OFFLINE_HOST_AFTER_MS)
	const connect = options.createDatabaseConnection ?? createDatabaseConnection
	const runDaemonPass = options.reconcileStaleDaemons ?? reconcileStaleDaemons
	const runLostPass = options.reconcileLostSessions ?? reconcileLostSessions
	const runOfflinePass = options.reconcileExpiredOfflineHosts ?? reconcileExpiredOfflineHosts
	const logError = options.logError ?? ((error) => console.error({ event: 'session_reconciliation_failed', error }))
	const logSummary =
		options.logSummary ?? ((result) => console.log({ event: 'session_reconciliation_completed', ...result }))
	let connection: DatabaseConnection | undefined

	try {
		connection = await connect(databaseUrl)
		const staleDaemons = await runDaemonPass(connection.db, staleDaemonCutoff)
		const lostSessions = await runLostPass(connection.db, invocationTime)
		const expiredOfflineHosts = await runOfflinePass(connection.db, offlineHostCutoff)
		const result: SweepResult = {
			success: true,
			invocationTime,
			staleDaemonCutoff,
			offlineHostCutoff,
			staleDaemons,
			lostSessions,
			expiredOfflineHosts,
		}
		logSummary(result)
		return result
	} catch (error) {
		logError(error)
		throw error
	} finally {
		await connection?.close()
	}
}
