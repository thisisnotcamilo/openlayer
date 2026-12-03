import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

import { codelayerAgentStateSnapshots } from '@openlayer/db/tables/codelayer-agent-state-snapshots'
import { sessions } from '@openlayer/db/tables/sessions'
import { asc } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { runExclusively, SNAPSHOT_RETENTION_LOCK_KEY } from '../../src/scheduled-jobs/scheduled-jobs'
import { runSnapshotRetention } from '../../src/scheduled-jobs/snapshot-retention'
import { createTestDb } from '../utils/test-db'

const DAY_MS = 24 * 60 * 60 * 1_000

describe('scheduled jobs with Postgres', () => {
	let testDb: Awaited<ReturnType<typeof createTestDb>>

	beforeAll(async () => {
		testDb = await createTestDb('scheduled_jobs')
	}, 60_000)

	afterAll(async () => {
		await testDb?.cleanup()
	}, 60_000)

	test('given snapshots 91 and 89 days old, when retention runs once, then only the 91-day state is tombstoned', async () => {
		const userId = `user_${randomUUID()}`
		const [session] = await testDb.db
			.insert(sessions)
			.values({
				coding_agent: 'claude',
				created_by: userId,
				host_id: randomUUID(),
				model: 'claude-sonnet-4-5',
				permissions_mode: 'default',
				provider: 'anthropic',
				resource_owner_user_id: userId,
				status: 'ready_for_input',
				title: 'retention',
				working_directory: tmpdir(),
			})
			.returning()
		const snapshot = (ageDays: number, runIndex: number) => ({
			session_id: session!.id,
			resource_owner_user_id: userId,
			run_index: runIndex,
			state: { ageDays },
			created_at: BigInt(Date.now() - ageDays * DAY_MS),
		})
		await testDb.db.insert(codelayerAgentStateSnapshots).values([snapshot(91, 0), snapshot(89, 1)])

		const result = await runSnapshotRetention(testDb.databaseUrl)

		expect(result).toMatchObject({ tombstonedRows: 1, stoppedReason: 'no_eligible_rows' })
		const rows = await testDb.db
			.select()
			.from(codelayerAgentStateSnapshots)
			.orderBy(asc(codelayerAgentStateSnapshots.run_index))
		expect(rows.map((row) => [row.state, row.tombstone_reason])).toEqual([
			[null, 'retention_expired'],
			[{ ageDays: 89 }, null],
		])
	})

	test('given one API process mid-run, when a second process ticks, then it skips and runs once the lock frees', async () => {
		let finishFirst: () => void = () => {}
		let firstStarted: () => void = () => {}
		const started = new Promise<void>((resolve) => (firstStarted = resolve))
		const first = runExclusively(testDb.databaseUrl, SNAPSHOT_RETENTION_LOCK_KEY, async () => {
			firstStarted()
			await new Promise<void>((resolve) => (finishFirst = resolve))
			return 'first'
		})
		await started

		const overlapping = await runExclusively(testDb.databaseUrl, SNAPSHOT_RETENTION_LOCK_KEY, async () => 'second')
		finishFirst()

		expect(overlapping).toEqual({ ran: false })
		expect(await first).toEqual({ ran: true, result: 'first' })
		expect(await runExclusively(testDb.databaseUrl, SNAPSHOT_RETENTION_LOCK_KEY, async () => 'second')).toEqual({
			ran: true,
			result: 'second',
		})
	})

	test('given a process that died holding the lock, when the next tick runs, then it takes the lock', async () => {
		const crashed = postgres(testDb.databaseUrl, { max: 1 })
		await crashed`SELECT pg_advisory_lock(${SNAPSHOT_RETENTION_LOCK_KEY})`
		expect(await runExclusively(testDb.databaseUrl, SNAPSHOT_RETENTION_LOCK_KEY, async () => 'blocked')).toEqual({
			ran: false,
		})

		await testDb.client`
			SELECT pg_terminate_backend(pid) FROM pg_locks
			WHERE locktype = 'advisory' AND objid = ${SNAPSHOT_RETENTION_LOCK_KEY} AND pid <> pg_backend_pid()
		`
		await crashed.end({ timeout: 1 }).catch(() => undefined)

		expect(await runExclusively(testDb.databaseUrl, SNAPSHOT_RETENTION_LOCK_KEY, async () => 'recovered')).toEqual({
			ran: true,
			result: 'recovered',
		})
	})
})
