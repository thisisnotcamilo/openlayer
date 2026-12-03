import { tmpdir } from 'node:os'

import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { call } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { updateUserSharingProcedure as liveUpdateUserSharingProcedure } from '../../src/orpc/api/sharing/user/update.effect'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

/**
 * User Sharing Tests - Three-Actor Pattern
 *
 * Tests verify:
 * - Owner can grant/update/revoke user permissions
 * - Stranger cannot manage user permissions
 * - ACL-holder with edit cannot manage other users' permissions
 * - DB state verification for all mutations
 */
describe('User Sharing - Three-Actor Pattern', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let effectRuntime: ReturnType<typeof createRuntimeWithTestPostgresLayer> | undefined
	let updateUserSharingProcedure: typeof liveUpdateUserSharingProcedure

	// Three actors
	const ownerUserId = 'user_owner_123'
	const aclHolderUserId = 'user_acl_holder_456'
	const strangerUserId = 'user_stranger_789'
	const targetUserId = 'user_target_999' // User to share with

	beforeAll(async () => {
		const testDb = await createTestDb('user_sharing')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		effectRuntime = createRuntimeWithTestPostgresLayer(db)
		updateUserSharingProcedure = bindProcedureToRuntime(liveUpdateUserSharingProcedure, effectRuntime)
	}, 30000)

	describe('sharing.user.update - grant permissions', () => {
		test.each(['read', 'comment'] as const)(
			'Owner can grant user %s permission and DB reflects changes',
			async (level) => {
				const [task] = await db
					.insert(tasks)
					.values({
						name: `task for ${level} grant`,
						resource_owner_user_id: ownerUserId,
						created_by: ownerUserId,
						default_working_directory: tmpdir(),
						setup_status: 'completed',
					})
					.returning()

				if (!task) throw new Error('Failed to create task')

				const result = await call(
					updateUserSharingProcedure,
					{ taskId: task.id, subjectUserId: targetUserId, permissionLevel: level },
					{
						context: createMockApiContext({
							auth: createMockApiAuth({ userId: ownerUserId }),
							services: { db },
						}),
					},
				)

				expect(result.acl).toBeDefined()
				expect(result.acl?.permission_level).toBe(level)
				expect(result.acl?.subject_user_id).toBe(targetUserId)

				// Verify DB state
				const [dbAcl] = await db
					.select()
					.from(taskUserAcl)
					.where(and(eq(taskUserAcl.task_id, task.id), eq(taskUserAcl.subject_user_id, targetUserId)))
					.limit(1)

				expect(dbAcl?.permission_level).toBe(level)
				expect(dbAcl?.granted_by).toBe(ownerUserId)
			},
		)

		test('Owner can grant user edit permission and DB reflects changes', async () => {
			const [task] = await db
				.insert(tasks)
				.values({
					name: 'task for edit grant',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
					default_working_directory: tmpdir(),
					setup_status: 'completed',
				})
				.returning()

			if (!task) throw new Error('Failed to create task')

			const result = await call(
				updateUserSharingProcedure,
				{ taskId: task.id, subjectUserId: targetUserId, permissionLevel: 'edit' },
				{
					context: createMockApiContext({
						auth: createMockApiAuth({ userId: ownerUserId }),
						services: { db },
					}),
				},
			)

			expect(result.acl).toBeDefined()
			expect(result.acl?.permission_level).toBe('edit')
			expect(result.acl?.subject_user_id).toBe(targetUserId)

			// Verify DB state
			const [dbAcl] = await db
				.select()
				.from(taskUserAcl)
				.where(and(eq(taskUserAcl.task_id, task.id), eq(taskUserAcl.subject_user_id, targetUserId)))
				.limit(1)

			expect(dbAcl?.permission_level).toBe('edit')
			expect(dbAcl?.granted_by).toBe(ownerUserId)
		})
	})

	describe('sharing.user.update - update permissions', () => {
		test('Owner can update user permission from read to edit and DB reflects changes', async () => {
			const [task] = await db
				.insert(tasks)
				.values({
					name: 'task for permission update',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
					default_working_directory: tmpdir(),
					setup_status: 'completed',
				})
				.returning()

			if (!task) throw new Error('Failed to create task')

			// First, grant read permission
			await db.insert(taskUserAcl).values({
				subject_user_id: targetUserId,
				task_id: task.id,
				resource_owner_user_id: ownerUserId,
				permission_level: 'read',
				granted_by: ownerUserId,
			})

			// Update to edit permission
			const result = await call(
				updateUserSharingProcedure,
				{ taskId: task.id, subjectUserId: targetUserId, permissionLevel: 'edit' },
				{
					context: createMockApiContext({
						auth: createMockApiAuth({ userId: ownerUserId }),
						services: { db },
					}),
				},
			)

			expect(result.acl?.permission_level).toBe('edit')

			// Verify DB state - should have edit permission now
			const [dbAcl] = await db
				.select()
				.from(taskUserAcl)
				.where(and(eq(taskUserAcl.task_id, task.id), eq(taskUserAcl.subject_user_id, targetUserId)))
				.limit(1)

			expect(dbAcl?.permission_level).toBe('edit')
		})

		test('Idempotency: granting same permission twice succeeds with one ACL entry', async () => {
			const [task] = await db
				.insert(tasks)
				.values({
					name: 'task for idempotency test',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
					default_working_directory: tmpdir(),
					setup_status: 'completed',
				})
				.returning()

			if (!task) throw new Error('Failed to create task')

			// Grant read permission first time
			await call(
				updateUserSharingProcedure,
				{ taskId: task.id, subjectUserId: targetUserId, permissionLevel: 'read' },
				{
					context: createMockApiContext({
						auth: createMockApiAuth({ userId: ownerUserId }),
						services: { db },
					}),
				},
			)

			// Grant read permission second time (should upsert, not error)
			const result = await call(
				updateUserSharingProcedure,
				{ taskId: task.id, subjectUserId: targetUserId, permissionLevel: 'read' },
				{
					context: createMockApiContext({
						auth: createMockApiAuth({ userId: ownerUserId }),
						services: { db },
					}),
				},
			)

			expect(result.acl?.permission_level).toBe('read')

			// Verify only one ACL entry exists
			const dbAcls = await db
				.select()
				.from(taskUserAcl)
				.where(and(eq(taskUserAcl.task_id, task.id), eq(taskUserAcl.subject_user_id, targetUserId)))

			expect(dbAcls.length).toBe(1)
		})
	})

	describe('sharing.user.update - revoke permissions', () => {
		test('Owner can revoke user permission (null) and ACL is deleted from DB', async () => {
			const [task] = await db
				.insert(tasks)
				.values({
					name: 'task for revoke',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
					default_working_directory: tmpdir(),
					setup_status: 'completed',
				})
				.returning()

			if (!task) throw new Error('Failed to create task')

			// First, grant read permission
			await db.insert(taskUserAcl).values({
				subject_user_id: targetUserId,
				task_id: task.id,
				resource_owner_user_id: ownerUserId,
				permission_level: 'read',
				granted_by: ownerUserId,
			})

			// Revoke permission (set to null)
			const result = await call(
				updateUserSharingProcedure,
				{ taskId: task.id, subjectUserId: targetUserId, permissionLevel: null },
				{
					context: createMockApiContext({
						auth: createMockApiAuth({ userId: ownerUserId }),
						services: { db },
					}),
				},
			)

			expect(result.acl).toBeNull()

			// Verify ACL is deleted from DB
			const [dbAcl] = await db
				.select()
				.from(taskUserAcl)
				.where(and(eq(taskUserAcl.task_id, task.id), eq(taskUserAcl.subject_user_id, targetUserId)))
				.limit(1)

			expect(dbAcl).toBeUndefined()
		})
	})

	describe('sharing.user.update - authorization failures', () => {
		test('Stranger cannot manage user permissions (gets FORBIDDEN) and DB is unchanged', async () => {
			const [task] = await db
				.insert(tasks)
				.values({
					name: 'task for stranger test',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
					default_working_directory: tmpdir(),
					setup_status: 'completed',
				})
				.returning()

			if (!task) throw new Error('Failed to create task')

			// Stranger tries to grant permission
			await expect(
				call(
					updateUserSharingProcedure,
					{ taskId: task.id, subjectUserId: targetUserId, permissionLevel: 'read' },
					{
						context: createMockApiContext({
							auth: createMockApiAuth({ userId: strangerUserId }),
							services: { db },
						}),
					},
				),
			).rejects.toThrow()

			// Verify no ACL was created
			const dbAcls = await db
				.select()
				.from(taskUserAcl)
				.where(and(eq(taskUserAcl.task_id, task.id), eq(taskUserAcl.subject_user_id, targetUserId)))

			expect(dbAcls.length).toBe(0)
		})

		test('ACL-holder with edit cannot manage other users permissions (gets FORBIDDEN)', async () => {
			const [task] = await db
				.insert(tasks)
				.values({
					name: 'task for acl holder test',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
					default_working_directory: tmpdir(),
					setup_status: 'completed',
				})
				.returning()

			if (!task) throw new Error('Failed to create task')

			// Grant edit ACL to aclHolderUserId
			await db.insert(taskUserAcl).values({
				subject_user_id: aclHolderUserId,
				task_id: task.id,
				resource_owner_user_id: ownerUserId,
				permission_level: 'edit',
				granted_by: ownerUserId,
			})

			// ACL holder tries to grant permission to another user
			await expect(
				call(
					updateUserSharingProcedure,
					{ taskId: task.id, subjectUserId: targetUserId, permissionLevel: 'read' },
					{
						context: createMockApiContext({
							auth: createMockApiAuth({ userId: aclHolderUserId }),
							services: { db },
						}),
					},
				),
			).rejects.toThrow()

			// Verify no ACL was created for targetUserId
			const dbAcls = await db
				.select()
				.from(taskUserAcl)
				.where(and(eq(taskUserAcl.task_id, task.id), eq(taskUserAcl.subject_user_id, targetUserId)))

			expect(dbAcls.length).toBe(0)
		})

		test("ACL-holder with read cannot revoke another member's access (gets FORBIDDEN) and the ACL stays", async () => {
			// Given a task shared read-only with the ACL-holder and for editing with another member
			const [task] = await db
				.insert(tasks)
				.values({
					name: 'task for read holder revoke',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
				})
				.returning()
			await db.insert(taskUserAcl).values([
				{
					subject_user_id: aclHolderUserId,
					task_id: task!.id,
					resource_owner_user_id: ownerUserId,
					permission_level: 'read',
					granted_by: ownerUserId,
				},
				{
					subject_user_id: targetUserId,
					task_id: task!.id,
					resource_owner_user_id: ownerUserId,
					permission_level: 'edit',
					granted_by: ownerUserId,
				},
			])

			// When the ACL-holder removes the other member
			const revoking = call(
				updateUserSharingProcedure,
				{ taskId: task!.id, subjectUserId: targetUserId, permissionLevel: null },
				{
					context: createMockApiContext({
						auth: createMockApiAuth({ userId: aclHolderUserId }),
						services: { db },
					}),
				},
			)

			// Then it is FORBIDDEN and the other member keeps edit access
			await expect(revoking).rejects.toMatchObject({ code: 'FORBIDDEN' })
			const [targetAcl] = await db
				.select()
				.from(taskUserAcl)
				.where(and(eq(taskUserAcl.task_id, task!.id), eq(taskUserAcl.subject_user_id, targetUserId)))
			expect(targetAcl?.permission_level).toBe('edit')
		})
	})

	afterAll(async () => {
		await effectRuntime?.dispose()
		await cleanupTestDb?.()
	}, 30000)
})
