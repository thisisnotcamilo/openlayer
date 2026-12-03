import { codelayerAgentStateSnapshots } from '@openlayer/db/tables/codelayer-agent-state-snapshots'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import {
	type AccessPrincipal,
	seedTaskAccessWorld,
	type TaskAccessWorld,
} from '@openlayer/test-fixtures/task-access-world'
import { call } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { updateSessionApiProcedure } from '../../src/orpc/api/sessions/update'
import { syncV2ApprovalsProcedure } from '../../src/orpc/api/sync/v2/approvals'
import { syncV2ConversationEventsProcedure } from '../../src/orpc/api/sync/v2/conversation-events'
import { syncV2QueuedMessagesProcedure } from '../../src/orpc/api/sync/v2/queued-messages'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('moving a session to another task', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let world: TaskAccessWorld

	const context = (principal: AccessPrincipal) =>
		createMockApiContext({ auth: createMockApiAuth({ userId: world.users[principal] }), services: { db } })
	const sessionRowIds = async (principal: AccessPrincipal) => {
		const read = { sorts: [] }
		const [events, approvals, queued] = await Promise.all([
			call(
				syncV2ConversationEventsProcedure,
				{
					...read,
					where: {
						type: 'comparison',
						field: ['session_id'],
						operator: 'eq',
						value: world.teamTask.sessionId,
					},
				},
				{ context: context(principal) },
			),
			call(syncV2ApprovalsProcedure, read, { context: context(principal) }),
			call(syncV2QueuedMessagesProcedure, read, { context: context(principal) }),
		])
		return [...events.rows, ...approvals.rows, ...queued.rows].map((row) => String(row.id))
	}

	beforeAll(async () => {
		const testDb = await createTestDb('session_move_access')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		world = await seedTaskAccessWorld(db)
		await db.insert(codelayerAgentStateSnapshots).values({
			session_id: world.teamTask.sessionId,
			task_id: world.teamTask.taskId,
			resource_owner_user_id: world.users.owner,
			run_index: 0,
			state: {},
		})
	}, 60_000)

	afterAll(async () => {
		await cleanupTestDb?.()
	}, 30_000)

	test("takes the session's transcript, approvals, queue, and snapshots out of the old task's audience", async () => {
		const moved = [world.teamTask.eventId, world.teamTask.approvalId, world.teamTask.queuedMessageId]
		expect(await sessionRowIds('outsider')).toEqual(expect.arrayContaining(moved))

		await call(
			updateSessionApiProcedure,
			{ sessionId: world.teamTask.sessionId, taskId: world.privateTask.taskId },
			{ context: context('owner') },
		)

		const outsiderRows = await sessionRowIds('outsider')
		for (const id of moved) expect(outsiderRows).not.toContain(id)
		expect(await sessionRowIds('viewer')).toEqual(expect.arrayContaining(moved))
		const stored = await Promise.all([
			db
				.select({ taskId: queuedMessages.task_id })
				.from(queuedMessages)
				.where(eq(queuedMessages.session_id, world.teamTask.sessionId)),
			db
				.select({ taskId: codelayerAgentStateSnapshots.task_id })
				.from(codelayerAgentStateSnapshots)
				.where(eq(codelayerAgentStateSnapshots.session_id, world.teamTask.sessionId)),
		])
		expect(stored.flat()).toEqual([{ taskId: world.privateTask.taskId }, { taskId: world.privateTask.taskId }])
	})
})
