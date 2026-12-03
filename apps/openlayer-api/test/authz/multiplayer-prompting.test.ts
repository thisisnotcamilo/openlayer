import { tmpdir } from 'node:os'

import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import {
	type AccessPrincipal,
	seedTaskAccessWorld,
	type TaskAccessWorld,
} from '@openlayer/test-fixtures/task-access-world'
import { call } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { updateMultiplayerPromptingEffectProcedure } from '../../src/orpc/api/sessions/multiplayer-prompting/update.effect'
import { deleteQueuedMessageEffectProcedure } from '../../src/orpc/api/sessions/queued-messages.effect'
import { syncV2SessionsProcedure } from '../../src/orpc/api/sync/v2/sessions'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('multiplayer prompting invitations', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let world: TaskAccessWorld
	let runtime: ReturnType<typeof createRuntimeWithTestPostgresLayer>

	const context = (principal: AccessPrincipal) =>
		createMockApiContext({ auth: createMockApiAuth({ userId: world.users[principal] }), services: { db } })
	const update = (principal: AccessPrincipal, sessionId: string, settings: Record<string, unknown>) =>
		call(
			bindProcedureToRuntime(updateMultiplayerPromptingEffectProcedure, runtime),
			{ sessionId, settings } as never,
			{ context: context(principal) },
		)
	const invite = (principal: AccessPrincipal, sessionId: string, invitee: AccessPrincipal) =>
		update(principal, sessionId, { enabled: true, addUserIds: [world.users[invitee]], duration: '1h' })
	const userGrants = async () =>
		(await db.select().from(taskUserAcl).where(eq(taskUserAcl.task_id, world.privateTask.taskId)))
			.map((acl) => `${acl.subject_user_id}:${acl.permission_level}`)
			.sort()
	/** Deleting a queued message needs prompt access to the session, so it observes what an invitation grants. */
	const deleteQueued = async (principal: AccessPrincipal, sessionId: string) => {
		const [message] = await db
			.insert(queuedMessages)
			.values({
				session_id: sessionId,
				task_id: world.privateTask.taskId,
				resource_owner_user_id: world.users.owner,
				user_id: world.users.owner,
				content: 'queued',
			})
			.returning({ id: queuedMessages.id })
		return call(
			bindProcedureToRuntime(deleteQueuedMessageEffectProcedure, runtime),
			{ sessionId, queuedMessageId: message!.id },
			{ context: context(principal) },
		)
	}
	const seedSession = async (creator: AccessPrincipal, taskId: string | null) => {
		const [session] = await db
			.insert(sessions)
			.values({
				task_id: taskId,
				resource_owner_user_id: world.users[creator],
				created_by: world.users[creator],
				host_id: world.prompterHostId,
				working_directory: tmpdir(),
				status: 'ready_for_input',
			})
			.returning({ id: sessions.id })
		return session!.id
	}

	beforeAll(async () => {
		const testDb = await createTestDb('multiplayer_prompting_access')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		world = await seedTaskAccessWorld(db)
		await db.update(organizationSettings).set({ multiplayer_prompting_enabled: true })
		runtime = createRuntimeWithTestPostgresLayer(db)
	}, 60_000)

	afterAll(async () => {
		await runtime?.dispose()
		await cleanupTestDb?.()
	}, 30_000)

	test('lets an invited task prompter prompt the session only until the invitation ends', async () => {
		const grantsBefore = await userGrants()
		await expect(deleteQueued('prompter', world.privateTask.sessionId)).rejects.toMatchObject({ code: 'FORBIDDEN' })

		await invite('owner', world.privateTask.sessionId, 'prompter')
		await expect(deleteQueued('prompter', world.privateTask.sessionId)).resolves.toBeDefined()

		await update('owner', world.privateTask.sessionId, { enabled: false })
		await expect(deleteQueued('prompter', world.privateTask.sessionId)).rejects.toMatchObject({ code: 'FORBIDDEN' })
		expect(await userGrants()).toEqual(grantsBefore)
	})

	test.each<AccessPrincipal>(['viewer', 'outsider'])(
		'refuses to invite the %s, who cannot prompt the task, and leaves the task grants alone',
		async (invitee) => {
			const grantsBefore = await userGrants()
			await expect(invite('owner', world.privateTask.sessionId, invitee)).rejects.toMatchObject({
				code: 'BAD_REQUEST',
			})
			expect(await userGrants()).toEqual(grantsBefore)
		},
	)

	test("refuses an edit grantee's invitation of an outsider into the grantee's own session", async () => {
		const sessionId = await seedSession('prompter', world.privateTask.taskId)
		const grantsBefore = await userGrants()
		await expect(invite('prompter', sessionId, 'outsider')).rejects.toMatchObject({ code: 'BAD_REQUEST' })
		expect(await userGrants()).toEqual(grantsBefore)
		const outsiderSessions = await call(syncV2SessionsProcedure, { sorts: [] }, { context: context('outsider') })
		expect(outsiderSessions.rows.map((row) => row.id)).not.toContain(sessionId)
	})

	test('refuses an invitation from a prompter who did not create the session', async () => {
		await expect(invite('prompter', world.privateTask.sessionId, 'viewer')).rejects.toMatchObject({
			code: 'FORBIDDEN',
		})
	})

	test('drops an invitee to view when their edit grant becomes read: rows stay, writes stop', async () => {
		// Given a second prompter invited into the owner's session
		const inviteeId = 'multiplayer-downgraded-invitee'
		await db.insert(taskUserAcl).values({
			task_id: world.privateTask.taskId,
			subject_user_id: inviteeId,
			resource_owner_user_id: world.users.owner,
			permission_level: 'edit',
			granted_by: world.users.owner,
		})
		const inviteeContext = createMockApiContext({
			auth: createMockApiAuth({ userId: inviteeId }),
			services: { db },
		})
		await update('owner', world.privateTask.sessionId, { enabled: true, addUserIds: [inviteeId], duration: '1h' })
		const deleteQueuedAsInvitee = async () => {
			const [message] = await db
				.insert(queuedMessages)
				.values({
					session_id: world.privateTask.sessionId,
					task_id: world.privateTask.taskId,
					resource_owner_user_id: world.users.owner,
					user_id: world.users.owner,
					content: 'queued',
				})
				.returning({ id: queuedMessages.id })
			return call(
				bindProcedureToRuntime(deleteQueuedMessageEffectProcedure, runtime),
				{ sessionId: world.privateTask.sessionId, queuedMessageId: message!.id },
				{ context: inviteeContext },
			)
		}
		await expect(deleteQueuedAsInvitee()).resolves.toBeDefined()

		// When the owner lowers the invitee's grant to read while the invitation is still open
		await db
			.update(taskUserAcl)
			.set({ permission_level: 'read' })
			.where(and(eq(taskUserAcl.task_id, world.privateTask.taskId), eq(taskUserAcl.subject_user_id, inviteeId)))

		// Then the invitee still reads the session's rows but can no longer write to it
		const rows = await call(syncV2SessionsProcedure, { sorts: [] }, { context: inviteeContext })
		expect(rows.rows.map((row) => row.id)).toContain(world.privateTask.sessionId)
		await expect(deleteQueuedAsInvitee()).rejects.toMatchObject({ code: 'FORBIDDEN' })
		await update('owner', world.privateTask.sessionId, { enabled: false })
	})

	test('lets the task owner end an invitation whose issuer lost prompt access, and nothing more', async () => {
		// Given the prompter's own session, with an invitation the prompter issued
		const sessionId = await seedSession('prompter', world.privateTask.taskId)
		const inviteeId = 'multiplayer-orphaned-invitee'
		await db.insert(taskUserAcl).values({
			task_id: world.privateTask.taskId,
			subject_user_id: inviteeId,
			resource_owner_user_id: world.users.owner,
			permission_level: 'edit',
			granted_by: world.users.owner,
		})
		await update('prompter', sessionId, { enabled: true, addUserIds: [inviteeId], duration: '1h' })

		// When the issuer's grant drops to read, so they no longer own the session
		const prompterGrant = and(
			eq(taskUserAcl.task_id, world.privateTask.taskId),
			eq(taskUserAcl.subject_user_id, world.users.prompter),
		)
		await db.update(taskUserAcl).set({ permission_level: 'read' }).where(prompterGrant)
		await expect(update('prompter', sessionId, { enabled: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })

		// Then the task owner may end the invitation but not extend it
		await expect(
			update('owner', sessionId, { enabled: true, addUserIds: [world.users.viewer], duration: '1h' }),
		).rejects.toMatchObject({ code: 'FORBIDDEN' })
		await expect(update('owner', sessionId, { enabled: false })).resolves.toBeDefined()
		const [ended] = await db.select().from(sessions).where(eq(sessions.id, sessionId))
		expect(ended?.multiplayer_prompting_user_ids).toEqual([])
		await db.update(taskUserAcl).set({ permission_level: 'edit' }).where(prompterGrant)
	})

	test('refuses an invitation to a session without a task', async () => {
		const sessionId = await seedSession('owner', null)
		await expect(invite('owner', sessionId, 'prompter')).rejects.toMatchObject({ code: 'BAD_REQUEST' })
	})
})
