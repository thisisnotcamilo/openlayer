import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { sessions } from '@openlayer/db/tables/sessions'
import { tasks } from '@openlayer/db/tables/tasks'
import { call } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import {
	TaskIntentClassifier,
	TaskIntentClassifierLive,
} from '../../src/effects/services/task-intent-classifier/task-intent-classifier.service'
import { runSessionTitleGenerationAsync } from '../../src/lib/session-title-generation'
import { generateTitleProcedure } from '../../src/orpc/api/ai/generate-title'
import { researchProcedure } from '../../src/orpc/daemon/agents/research'
import { upsertArtifactProcedure } from '../../src/orpc/daemon/artifacts/upsert'
import { updateSessionProcedure } from '../../src/orpc/daemon/sessions/update'
import { createMockApiAuth, createMockApiContext, createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

// The production env file ships ANTHROPIC_API_KEY empty (P3-18). The Anthropic provider accepts an
// empty key and sends the request anyway, so these paths are driven with the key empty, as deployed.
describe('API model features and the Anthropic key', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let taskId: string
	const userId = 'user_ai_without_key'
	const hostId = randomUUID()
	let modelRequests: string[] = []
	const realFetch = globalThis.fetch

	beforeAll(async () => {
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = input instanceof Request ? input.url : String(input)
			if (new URL(url).hostname !== 'api.anthropic.com') return realFetch(input, init)
			modelRequests.push(url)
			return Response.json(
				{ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } },
				{ status: 401 },
			)
		})
		const testDb = await createTestDb('ai_without_key')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		const [task] = await db
			.insert(tasks)
			.values({
				name: 'ai task',
				resource_owner_user_id: userId,
				created_by: userId,
			})
			.returning()
		if (!task) throw new Error('Unable to insert task for setup')
		taskId = task.id
	}, 60000)

	afterAll(async () => {
		vi.restoreAllMocks()
		await cleanupTestDb?.()
	}, 30000)

	beforeEach(() => {
		modelRequests = []
	})

	afterEach(() => {
		vi.unstubAllEnvs()
	})

	const apiContext = () =>
		createMockApiContext({
			auth: createMockApiAuth({ userId }),
			services: { db },
		})
	const daemonContext = () =>
		createMockDaemonContext({
			auth: createMockDaemonAuth({ userId, hostId }),
			services: { db },
		})

	async function insertSession(overrides: Partial<typeof sessions.$inferInsert> = {}) {
		const [session] = await db
			.insert(sessions)
			.values({
				resource_owner_user_id: userId,
				created_by: userId,
				host_id: hostId,
				task_id: taskId,
				working_directory: tmpdir(),
				coding_agent: 'claude',
				provider: 'anthropic',
				model: 'claude-sonnet-4-5',
				permissions_mode: 'default',
				status: 'running',
				...overrides,
			})
			.returning()
		if (!session) throw new Error('Unable to insert session for setup')
		return session
	}

	const features = {
		'task title': () =>
			call(generateTitleProcedure, { text: 'Fix the login redirect loop' }, { context: apiContext() }),
		'task intent classification': () =>
			Effect.runPromise(
				Effect.gen(function* () {
					const classifier = yield* TaskIntentClassifier
					return yield* classifier.classify('Fix the login redirect loop')
				}).pipe(Effect.provide(TaskIntentClassifierLive)),
			),
		'first-session title': async () => {
			const session = await insertSession({ title: null })
			await runSessionTitleGenerationAsync(db, {
				sessionId: session.id,
				userId,
				prompt: 'Fix the login redirect loop',
				ticketId: null,
			})
			return session.id
		},
		'documentation research': () =>
			call(
				researchProcedure,
				{ question: 'How do I paginate?', packageName: 'drizzle-orm', language: 'typescript' },
				{ context: daemonContext() },
			),
		'design question count': async () => {
			const session = await insertSession({ labels: [{ name: 'rpi:design', title: 'design' }] })
			return call(
				upsertArtifactProcedure,
				{
					taskId,
					sessionId: session.id,
					fileName: `design-${session.id}.md`,
					content: '# Design\n\n## Open questions\n\n1. Which queue?',
					frontmatter: { type: 'design-discussion' },
				},
				{ context: daemonContext() },
			)
		},
		'next-step extraction': async () => {
			const session = await insertSession()
			await db.insert(conversationEvents).values({
				session_id: session.id,
				resource_owner_user_id: userId,
				task_id: taskId,
				event_type: 'message',
				role: 'assistant',
				content: 'The plan is ready. Next, run /implement_plan to build it.',
			})
			return call(
				updateSessionProcedure,
				{ sessionId: session.id, status: 'ready_for_input' },
				{ context: daemonContext() },
			)
		},
	} satisfies Record<string, () => Promise<unknown>>

	describe('with the key empty', () => {
		beforeEach(() => {
			vi.stubEnv('ANTHROPIC_API_KEY', '')
		})

		test('task title falls back to the first line of the prompt, without the slash command', async () => {
			const result = await call(
				generateTitleProcedure,
				{ text: '  /rpi:research Fix the login redirect loop on Safari\nIt started after the cookie change.' },
				{ context: apiContext() },
			)
			expect(result).toEqual({ title: 'Fix the login redirect loop on Safari' })
			expect(modelRequests).toEqual([])
		})

		test('a long prompt line becomes a title of at most 64 characters ending in an ellipsis', async () => {
			const line = 'Rework the artifact upload pipeline so that large attachments stream to Garage in parts'
			const { title } = await call(generateTitleProcedure, { text: line }, { context: apiContext() })
			expect(title).toBe('Rework the artifact upload pipeline so that large attachments s…')
			expect(title.length).toBeLessThanOrEqual(64)
			expect(modelRequests).toEqual([])
		})

		test('task intent classification labels the task as implementation', async () => {
			await expect(features['task intent classification']()).resolves.toBe('implementation')
			expect(modelRequests).toEqual([])
		})

		test('first-session title falls back to the first line of the prompt', async () => {
			const session = await insertSession({ title: null })
			await runSessionTitleGenerationAsync(db, {
				sessionId: session.id,
				userId,
				prompt: '/rpi:research Fix the login redirect loop on Safari\nIt started after the cookie change.',
				ticketId: null,
			})
			const [stored] = await db.select().from(sessions).where(eq(sessions.id, session.id))
			expect(stored?.title).toBe('Fix the login redirect loop on Safari')
			expect(modelRequests).toEqual([])
		})

		test('first-session title keeps a title the session already has', async () => {
			const session = await insertSession({ title: 'Named by the user' })
			await runSessionTitleGenerationAsync(db, {
				sessionId: session.id,
				userId,
				prompt: 'Fix the login redirect loop',
				ticketId: null,
			})
			const [stored] = await db.select().from(sessions).where(eq(sessions.id, session.id))
			expect(stored?.title).toBe('Named by the user')
		})

		test('documentation research answers that it is off', async () => {
			await expect(features['documentation research']()).resolves.toMatchObject({ success: false })
			expect(modelRequests).toEqual([])
		})

		test('a design artifact is saved without a question count', async () => {
			const result = await features['design question count']()
			expect(result.artifactId).toBeTypeOf('string')
			expect(result).not.toHaveProperty('designQuestionsResolved')
			expect(modelRequests).toEqual([])
		})

		test('a session that finishes its turn is updated without next-step extraction', async () => {
			await expect(features['next-step extraction']()).resolves.toMatchObject({ success: true })
			// Extraction runs after the response; the key-set case shows it calls out within this window.
			await new Promise((resolve) => setTimeout(resolve, 1500))
			expect(modelRequests).toEqual([])
		})
	})

	describe('with a key set', () => {
		test.each(Object.entries(features))('%s reaches the model client', async (_name, run) => {
			vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test')
			await run().catch(() => null)
			await vi.waitFor(() => expect(modelRequests.length).toBeGreaterThan(0), { timeout: 5000 })
		})

		// Failed model calls retry for up to 1.5 s; let them land on the spy before it is restored.
		afterAll(() => new Promise((resolve) => setTimeout(resolve, 2000)))
	})
})
