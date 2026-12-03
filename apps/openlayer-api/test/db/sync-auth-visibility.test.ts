import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

import { taskSharedRowsVisibleTo } from '@openlayer/db/authz'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('session sync visibility', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	const viewerUserId = 'user_viewer'
	const otherUserId = 'user_other'
	const hostId = randomUUID()

	beforeAll(async () => {
		const testDb = await createTestDb('sync_auth_visibility')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
	}, 30000)

	afterAll(async () => {
		await cleanupTestDb?.()
	}, 30000)

	async function insertSession(ownerUserId: string, taskId: string | null): Promise<string> {
		const [session] = await db
			.insert(sessions)
			.values({
				resource_owner_user_id: ownerUserId,
				created_by: ownerUserId,
				host_id: hostId,
				task_id: taskId,
				title: 'sync auth visibility',
				working_directory: tmpdir(),
				coding_agent: 'claude',
				provider: 'anthropic',
				model: 'claude-sonnet-4-5',
				permissions_mode: 'default',
				status: 'ready_for_input',
			})
			.returning({ id: sessions.id })
		if (!session) throw new Error('Unable to insert session')
		return session.id
	}

	test('shows owned task-less sessions and team-shared task sessions, and hides the rest', async () => {
		// Given sessions with and without a task, owned by the viewer or by someone else
		const ownedWithoutTask = await insertSession(viewerUserId, null)
		await insertSession(otherUserId, null)
		const [sharedTask] = await db
			.insert(tasks)
			.values({
				name: 'shared',
				resource_owner_user_id: otherUserId,
				created_by: otherUserId,
			})
			.returning()
		const [privateTask] = await db
			.insert(tasks)
			.values({
				name: 'private',
				resource_owner_user_id: otherUserId,
				created_by: otherUserId,
			})
			.returning()
		if (!sharedTask || !privateTask) throw new Error('Unable to insert tasks')
		await db.insert(taskOrganizationAcl).values({
			task_id: sharedTask.id,
			resource_owner_user_id: otherUserId,
			permission_level: 'read',
			granted_by: otherUserId,
		})
		const onSharedTask = await insertSession(otherUserId, sharedTask.id)
		await insertSession(otherUserId, privateTask.id)

		// When the viewer's sync filter selects sessions
		const visible = await db
			.select({ id: sessions.id })
			.from(sessions)
			.where(taskSharedRowsVisibleTo(sessions, { userId: viewerUserId }))

		// Then exactly the owned task-less session and the team-shared task session are visible
		expect(visible.map((row) => row.id).sort()).toEqual([ownedWithoutTask, onSharedTask].sort())
	})
})
