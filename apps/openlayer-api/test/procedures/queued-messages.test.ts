import { tmpdir } from 'node:os'

import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import type { SessionStatus } from '@openlayer/db/tables/sessions'
import { sessions } from '@openlayer/db/tables/sessions'
import { call } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { uuidv7 } from 'uuidv7'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { deleteQueuedMessageEffectProcedure as liveDeleteQueuedMessageEffectProcedure } from '../../src/orpc/api/sessions/queued-messages.effect'
import { updateQueuedMessageEffectProcedure as liveUpdateQueuedMessageEffectProcedure } from '../../src/orpc/api/sessions/queued-messages.update.effect'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { seedPromptableTask } from '../utils/promptable-task'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('api/sessions/queuedMessages', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let effectRuntime: ReturnType<typeof createRuntimeWithTestPostgresLayer> | undefined
	let deleteQueuedMessageProcedure: typeof liveDeleteQueuedMessageEffectProcedure
	let updateQueuedMessageProcedure: typeof liveUpdateQueuedMessageEffectProcedure

	const userId = 'user_queued_messages'
	const prompterUserId = 'user_queued_messages_prompter'
	const hostId = uuidv7()

	beforeAll(async () => {
		const testDb = await createTestDb('queued_messages')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		effectRuntime = createRuntimeWithTestPostgresLayer(db)
		deleteQueuedMessageProcedure = bindProcedureToRuntime(liveDeleteQueuedMessageEffectProcedure, effectRuntime)
		updateQueuedMessageProcedure = bindProcedureToRuntime(liveUpdateQueuedMessageEffectProcedure, effectRuntime)

		await db.insert(onlineHosts).values({
			host_id: hostId,
			user_id: userId,
		})

		// Multiplayer Prompting grants only take effect when the instance setting is enabled.
		await db.update(organizationSettings).set({ multiplayer_prompting_enabled: true })
	}, 60000)

	afterAll(async () => {
		await effectRuntime?.dispose()
		await cleanupTestDb?.()
	}, 30000)

	function makeContext(uid = userId) {
		return createMockApiContext({
			auth: createMockApiAuth({ userId: uid }),
			services: { db },
		})
	}

	async function createSessionWithStatus(status: SessionStatus) {
		const sessionId = uuidv7()
		await db.insert(sessions).values({
			id: sessionId,
			resource_owner_user_id: userId,
			created_by: userId,
			host_id: hostId,
			status,
			prompt: 'test prompt',
			working_directory: tmpdir(),
			last_activity_at: BigInt(Date.now()),
		})
		return sessionId
	}

	// Standalone session owned by `userId` with an active Multiplayer Prompting grant for
	// the given collaborators. Started 1s ago, unlimited by default so the grant is live.
	async function createSessionWithGrant(
		grantedUserIds: string[],
		{ startedAt = BigInt(Date.now() - 1000), expiresAt = null as bigint | null } = {},
	) {
		const sessionId = uuidv7()
		await db.insert(sessions).values({
			id: sessionId,
			task_id: await seedPromptableTask(db, { ownerUserId: userId, prompterUserIds: grantedUserIds }),
			resource_owner_user_id: userId,
			created_by: userId,
			host_id: hostId,
			status: 'running',
			prompt: 'test prompt',
			working_directory: tmpdir(),
			last_activity_at: BigInt(Date.now()),
			multiplayer_prompting_user_ids: grantedUserIds,
			multiplayer_prompting_started_at: startedAt,
			multiplayer_prompting_expires_at: expiresAt,
		})
		return sessionId
	}

	async function queueMessage(sessionId: string, messageId: string, text: string) {
		await db.insert(queuedMessages).values({
			id: messageId,
			session_id: sessionId,
			resource_owner_user_id: userId,
			user_id: userId,
			content: text,
			status: 'pending',
		})
	}

	describe('update', () => {
		test('updates the content of a pending queued message', async () => {
			const sessionId = await createSessionWithStatus('running')
			const messageId = uuidv7()

			await queueMessage(sessionId, messageId, 'Original content')

			const result = await call(
				updateQueuedMessageProcedure,
				{ sessionId, queuedMessageId: messageId, text: 'Edited content' },
				{ context: makeContext() },
			)

			expect(result.success).toBe(true)
			expect(result.transactionId).toBeTypeOf('string')

			const [row] = await db.select().from(queuedMessages).where(eq(queuedMessages.id, messageId))
			expect(row).toBeDefined()
			expect(row!.content).toBe('Edited content')
			expect(row!.status).toBe('pending')
		})

		test('rejects update for non-existent message', async () => {
			const sessionId = await createSessionWithStatus('running')

			await expect(
				call(
					updateQueuedMessageProcedure,
					{ sessionId, queuedMessageId: uuidv7(), text: 'Should fail' },
					{ context: makeContext() },
				),
			).rejects.toThrow()
		})

		test('rejects update for already-delivered message with QUEUED_MESSAGE_UPDATE_FAILED', async () => {
			const sessionId = await createSessionWithStatus('running')
			const messageId = uuidv7()

			await queueMessage(sessionId, messageId, 'Will be delivered')

			// Manually mark as delivered to simulate auto-continue
			await db.update(queuedMessages).set({ status: 'delivered' }).where(eq(queuedMessages.id, messageId))

			const error = await call(
				updateQueuedMessageProcedure,
				{ sessionId, queuedMessageId: messageId, text: 'Too late' },
				{ context: makeContext() },
			).then(
				() => null,
				(err) => err as { code?: string; status?: number },
			)

			expect(error).not.toBeNull()
			expect(error!.code).toBe('QUEUED_MESSAGE_UPDATE_FAILED')
			expect(error!.status).toBe(400)
		})

		test('rejects update from unauthorized user', async () => {
			const sessionId = await createSessionWithStatus('running')
			const messageId = uuidv7()

			await queueMessage(sessionId, messageId, 'Not yours to edit')

			await expect(
				call(
					updateQueuedMessageProcedure,
					{ sessionId, queuedMessageId: messageId, text: 'Should fail' },
					{ context: makeContext('different-user-id') },
				),
			).rejects.toThrow()
		})
	})

	describe('delete', () => {
		test('deletes a pending queued message', async () => {
			const sessionId = await createSessionWithStatus('running')
			const messageId = uuidv7()

			await queueMessage(sessionId, messageId, 'To be deleted')

			const result = await call(
				deleteQueuedMessageProcedure,
				{ sessionId, queuedMessageId: messageId },
				{ context: makeContext() },
			)

			expect(result.success).toBe(true)
			expect(result.transactionId).toBeTypeOf('string')

			const rows = await db.select().from(queuedMessages).where(eq(queuedMessages.id, messageId))
			expect(rows).toHaveLength(0)
		})

		test('rejects delete for non-existent message', async () => {
			const sessionId = await createSessionWithStatus('running')

			await expect(
				call(
					deleteQueuedMessageProcedure,
					{ sessionId, queuedMessageId: uuidv7() },
					{ context: makeContext() },
				),
			).rejects.toThrow()
		})

		test('rejects delete for already-delivered message', async () => {
			const sessionId = await createSessionWithStatus('running')
			const messageId = uuidv7()

			await queueMessage(sessionId, messageId, 'Will be delivered')

			// Manually mark as delivered to simulate auto-continue
			await db.update(queuedMessages).set({ status: 'delivered' }).where(eq(queuedMessages.id, messageId))

			await expect(
				call(
					deleteQueuedMessageProcedure,
					{ sessionId, queuedMessageId: messageId },
					{ context: makeContext() },
				),
			).rejects.toThrow()
		})

		test('rejects delete from unauthorized user', async () => {
			const sessionId = await createSessionWithStatus('running')
			const messageId = uuidv7()

			await queueMessage(sessionId, messageId, 'Not yours to delete')

			await expect(
				call(
					deleteQueuedMessageProcedure,
					{ sessionId, queuedMessageId: messageId },
					{ context: makeContext('different-user-id') },
				),
			).rejects.toThrow()
		})
	})

	// Multiplayer Prompting: an active collaborator manages the shared queue like they
	// interrupt (prompt-level), not just the session creator.
	describe('multiplayer prompter access', () => {
		test('allows an active prompter to edit a queued message', async () => {
			const sessionId = await createSessionWithGrant([prompterUserId])
			const messageId = uuidv7()
			await queueMessage(sessionId, messageId, 'Owner queued this')

			const result = await call(
				updateQueuedMessageProcedure,
				{ sessionId, queuedMessageId: messageId, text: 'Prompter edited this' },
				{ context: makeContext(prompterUserId) },
			)

			expect(result.success).toBe(true)
			const [row] = await db.select().from(queuedMessages).where(eq(queuedMessages.id, messageId))
			expect(row!.content).toBe('Prompter edited this')
		})

		test('allows an active prompter to delete a queued message', async () => {
			const sessionId = await createSessionWithGrant([prompterUserId])
			const messageId = uuidv7()
			await queueMessage(sessionId, messageId, 'Delete me')

			const result = await call(
				deleteQueuedMessageProcedure,
				{ sessionId, queuedMessageId: messageId },
				{ context: makeContext(prompterUserId) },
			)

			expect(result.success).toBe(true)
			const rows = await db.select().from(queuedMessages).where(eq(queuedMessages.id, messageId))
			expect(rows).toHaveLength(0)
		})

		test('rejects queue management from a prompter whose grant has expired', async () => {
			const sessionId = await createSessionWithGrant([prompterUserId], {
				startedAt: BigInt(Date.now() - 10_000),
				expiresAt: BigInt(Date.now() - 1_000),
			})
			const messageId = uuidv7()
			await queueMessage(sessionId, messageId, 'Owner queued this')

			await expect(
				call(
					updateQueuedMessageProcedure,
					{ sessionId, queuedMessageId: messageId, text: 'Too late' },
					{ context: makeContext(prompterUserId) },
				),
			).rejects.toThrow()
		})
	})
})
