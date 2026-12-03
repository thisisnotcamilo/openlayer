import { Effect, Schedule } from 'effect'
import postgres from 'postgres'

import { requireEnvironment } from '../lib/environment'
import { logger } from '../logger'
import { runSnapshotRetention } from './snapshot-retention'
import { runStaleDaemonSweep } from './stale-daemon-sweep'

const STALE_DAEMON_SWEEP_LOCK_KEY = 7_340_001
export const SNAPSHOT_RETENTION_LOCK_KEY = 7_340_002

// The lock is session-scoped on its own connection, so closing that connection, or the process dying
// mid-run, releases it and the next tick on any API process takes over.
export async function runExclusively<A>(
	databaseUrl: string,
	lockKey: number,
	job: () => Promise<A>,
): Promise<{ ran: true; result: A } | { ran: false }> {
	const lockClient = postgres(databaseUrl, { max: 1, connect_timeout: 5 })
	try {
		const [row] = await lockClient<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${lockKey}) AS locked`
		if (!row?.locked) return { ran: false }
		return { ran: true, result: await job() }
	} finally {
		await lockClient.end({ timeout: 5 })
	}
}

function scheduledJob(name: string, lockKey: number, job: (databaseUrl: string) => Promise<unknown>) {
	return Effect.tryPromise(() => {
		const databaseUrl = requireEnvironment('DATABASE_URL')
		return runExclusively(databaseUrl, lockKey, () => job(databaseUrl))
	}).pipe(
		Effect.tap((outcome) =>
			Effect.sync(() => {
				if (!outcome.ran) logger.info(`Skipped ${name}: another API process holds its lock`)
			}),
		),
		Effect.catch((error) => Effect.sync(() => logger.error(error, { error_type: `scheduled_job_${name}` }))),
	)
}

export const scheduledJobs = Effect.all(
	[
		scheduledJob('stale_daemon_sweep', STALE_DAEMON_SWEEP_LOCK_KEY, runStaleDaemonSweep).pipe(
			Effect.repeat(Schedule.spaced('1 minute')),
		),
		// Runs once at startup too, which catches up a 04:15 run missed while the API was down.
		scheduledJob('snapshot_retention', SNAPSHOT_RETENTION_LOCK_KEY, runSnapshotRetention).pipe(
			Effect.repeat(Schedule.cron('15 4 * * *', 'UTC')),
		),
	],
	{ concurrency: 'unbounded', discard: true },
)
