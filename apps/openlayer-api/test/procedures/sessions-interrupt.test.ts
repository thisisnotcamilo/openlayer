import { tmpdir } from 'node:os'

import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import type { SessionStatus } from '@openlayer/db/tables/sessions'
import { sessions } from '@openlayer/db/tables/sessions'
import { call } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { uuidv7 } from 'uuidv7'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { interruptSessionProcedure as liveInterruptSessionProcedure } from '../../src/orpc/api/sessions/interrupt'
import { updateSessionProcedure } from '../../src/orpc/daemon/sessions/update'
import { createMockApiAuth, createMockApiContext, createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('api/sessions/interrupt', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let effectRuntime: ReturnType<typeof createRuntimeWithTestPostgresLayer> | undefined
	let interruptSessionProcedure: typeof liveInterruptSessionProcedure

	const userId = 'user_sessions_interrupt'
	const hostId = uuidv7()

	beforeAll(async () => {
		const testDb = await createTestDb('sessions_interrupt')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		effectRuntime = createRuntimeWithTestPostgresLayer(db)
		interruptSessionProcedure = bindProcedureToRuntime(liveInterruptSessionProcedure, effectRuntime)

		// Register a host so sessions can reference it
		await db.insert(onlineHosts).values({
			host_id: hostId,
			user_id: userId,
		})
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

	function makeDaemonContext() {
		return createMockDaemonContext({
			auth: createMockDaemonAuth({ userId, hostId }),
			services: { db },
		})
	}

	/** Helper to create a session with a given status */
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

	test('interrupts a running session', async () => {
		const sessionId = await createSessionWithStatus('running')

		const result = await call(interruptSessionProcedure, { sessionId }, { context: makeContext() })

		expect(result.success).toBe(true)
		expect(result.transactionId).toBeTypeOf('string')

		const [updated] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1)
		expect(updated!.status).toBe('interrupt_requested')
	})

	test('interrupts a needs_approval session', async () => {
		const sessionId = await createSessionWithStatus('needs_approval')

		const result = await call(interruptSessionProcedure, { sessionId }, { context: makeContext() })

		expect(result.success).toBe(true)
		expect(result.transactionId).toBeTypeOf('string')

		const [updated] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1)
		expect(updated!.status).toBe('interrupt_requested')
	})

	test('interrupts a launching session', async () => {
		const sessionId = await createSessionWithStatus('launching')

		const result = await call(interruptSessionProcedure, { sessionId }, { context: makeContext() })

		expect(result.success).toBe(true)
		const [updated] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1)
		expect(updated!.status).toBe('interrupt_requested')
	})

	test('rejects interrupt for failed session', async () => {
		const sessionId = await createSessionWithStatus('failed')

		await expect(call(interruptSessionProcedure, { sessionId }, { context: makeContext() })).rejects.toThrow()
	})

	test('rejects interrupt for ready_for_input session', async () => {
		const sessionId = await createSessionWithStatus('ready_for_input')

		await expect(call(interruptSessionProcedure, { sessionId }, { context: makeContext() })).rejects.toThrow()
	})

	test('rejects interrupt for interrupted session', async () => {
		const sessionId = await createSessionWithStatus('interrupted')

		await expect(call(interruptSessionProcedure, { sessionId }, { context: makeContext() })).rejects.toThrow()
	})

	test('rejects interrupt from unauthorized user', async () => {
		const sessionId = await createSessionWithStatus('running')

		await expect(
			call(interruptSessionProcedure, { sessionId }, { context: makeContext('different-user-id') }),
		).rejects.toThrow()
	})
})
