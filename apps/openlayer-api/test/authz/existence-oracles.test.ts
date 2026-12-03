import { seedTaskAccessWorld, type TaskAccessWorld } from '@openlayer/test-fixtures/task-access-world'
import { call } from '@orpc/server'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { uuidv7 } from 'uuidv7'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { resolveApprovalEffectProcedure } from '../../src/orpc/api/approvals/resolve.effect'
import { ensurePullRequestStreamProcedure } from '../../src/orpc/api/integrations/github/pull-requests/ensure-stream.effect'
import { artifactInfoProcedure } from '../../src/orpc/api/public/artifacts/info'
import { continueSessionProcedure } from '../../src/orpc/api/sessions/continue'
import { interruptSessionProcedure } from '../../src/orpc/api/sessions/interrupt'
import { launchSessionProcedure } from '../../src/orpc/api/sessions/launch'
import { updateMultiplayerPromptingEffectProcedure } from '../../src/orpc/api/sessions/multiplayer-prompting/update.effect'
import { updateSessionApiProcedure } from '../../src/orpc/api/sessions/update'
import { continueSessionV2Procedure } from '../../src/orpc/api/sessions/v2/continue'
import { createApprovalProcedure } from '../../src/orpc/daemon/approvals/create'
import { createEventProcedure } from '../../src/orpc/daemon/sessions/events/create'
import { reportSessionRepositoriesProcedure } from '../../src/orpc/daemon/sessions/repositories/report.effect'
import { createMockApiAuth, createMockApiContext, createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

/** What a caller learns from a refusal: its code and message, nothing else. */
const answerOf = async (attempt: Promise<unknown>) => {
	try {
		return { resolved: await attempt }
	} catch (error) {
		const { code, data } = error as { code?: string; data?: unknown }
		return { code, data }
	}
}

describe('existence oracles: a hidden row answers like a missing one', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let world: TaskAccessWorld
	let runtime: ReturnType<typeof createRuntimeWithTestPostgresLayer>

	beforeAll(async () => {
		const testDb = await createTestDb('existence_oracles')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		world = await seedTaskAccessWorld(db)
		runtime = createRuntimeWithTestPostgresLayer(db)
	}, 60_000)

	afterAll(async () => {
		await runtime?.dispose()
		await cleanupTestDb?.()
	}, 30_000)

	const outsider = () =>
		createMockApiContext({ auth: createMockApiAuth({ userId: world.users.outsider }), services: { db } })
	/** A daemon that does not run the session: another user's, on the host the session runs on. */
	const outsidersDaemon = () =>
		createMockDaemonContext({
			auth: createMockDaemonAuth({ userId: world.users.prompter, hostId: world.ownerHostId }),
			services: { db },
		})

	const procedures: {
		name: string
		attempt: (id: { session: string; approval: string; artifact: string }) => Promise<unknown>
	}[] = [
		{
			name: 'sessions.continue',
			attempt: (id) =>
				call(continueSessionProcedure, { sessionId: id.session, text: 'hi' } as never, { context: outsider() }),
		},
		{
			name: 'sessions.v2.continue',
			attempt: (id) =>
				call(
					bindProcedureToRuntime(continueSessionV2Procedure, runtime),
					{ sessionId: id.session, text: 'hi', intent: 'send' },
					{ context: outsider() },
				),
		},
		{
			name: 'sessions.interrupt',
			attempt: (id) =>
				call(
					bindProcedureToRuntime(interruptSessionProcedure, runtime),
					{ sessionId: id.session },
					{ context: outsider() },
				),
		},
		{
			name: 'sessions.launch',
			attempt: (id) =>
				call(
					launchSessionProcedure,
					{ draftId: id.session, text: 'hi', workingDirectory: '/tmp', hostId: world.ownerHostId } as never,
					{ context: outsider() },
				),
		},
		{
			name: 'sessions.update',
			attempt: (id) =>
				call(updateSessionApiProcedure, { sessionId: id.session, title: 'x' }, { context: outsider() }),
		},
		{
			name: 'approvals.resolve',
			attempt: (id) =>
				call(
					bindProcedureToRuntime(resolveApprovalEffectProcedure, runtime),
					{ approvalId: id.approval, decision: 'approve' },
					{ context: outsider() },
				),
		},
		{
			name: 'sessions.multiplayerPrompting.update',
			attempt: (id) =>
				call(
					bindProcedureToRuntime(updateMultiplayerPromptingEffectProcedure, runtime),
					{ sessionId: id.session, settings: { enabled: false } },
					{ context: outsider() },
				),
		},
		{
			name: 'integrations.github.pullRequests.ensureStream',
			attempt: (id) =>
				call(
					bindProcedureToRuntime(ensurePullRequestStreamProcedure, runtime),
					{ sessionId: id.session },
					{ context: outsider() },
				),
		},
		{
			name: 'daemon sessions.events.create',
			attempt: (id) =>
				call(
					createEventProcedure,
					{
						sessionId: id.session,
						codingAgentSessionId: 'agent',
						eventType: 'message',
						role: 'assistant',
						content: 'x',
					},
					{ context: outsidersDaemon() },
				),
		},
		{
			name: 'daemon sessions.repositories.report',
			attempt: (id) =>
				call(
					bindProcedureToRuntime(reportSessionRepositoriesProcedure, runtime),
					{ sessionId: id.session, repositories: [{ localPath: '/tmp/repo', branch: 'victim-branch' }] },
					{ context: outsidersDaemon() },
				),
		},
		{
			name: 'daemon approvals.create',
			attempt: (id) =>
				call(createApprovalProcedure, { sessionId: id.session, toolName: 'Bash', toolInput: {} } as never, {
					context: outsidersDaemon(),
				}),
		},
		{
			name: 'public.artifacts.info',
			attempt: (id) => call(artifactInfoProcedure, { artifactId: id.artifact }, { context: outsider() }),
		},
	]

	test.each(procedures)('$name', async ({ attempt }) => {
		const hidden = {
			session: world.privateTask.sessionId,
			approval: world.privateTask.approvalId,
			artifact: world.privateTask.artifactId,
		}
		const missing = { session: uuidv7(), approval: uuidv7(), artifact: uuidv7() }

		const [hiddenAnswer, missingAnswer] = [await answerOf(attempt(hidden)), await answerOf(attempt(missing))]

		expect(hiddenAnswer).toEqual(missingAnswer)
	})
})
