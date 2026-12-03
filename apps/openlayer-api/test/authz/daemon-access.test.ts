import { randomBytes, randomUUID } from 'node:crypto'

import { codelayerAgentState } from '@openlayer/db/tables/codelayer-agent-state'
import { codelayerAgentStateSnapshots } from '@openlayer/db/tables/codelayer-agent-state-snapshots'
import { providerLoginRequests } from '@openlayer/db/tables/provider-login-requests'
import { tasks } from '@openlayer/db/tables/tasks'
import {
	type AccessPrincipal,
	seedTaskAccessWorld,
	type TaskAccessWorld,
} from '@openlayer/test-fixtures/task-access-world'
import { call } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createApprovalProcedure } from '../../src/orpc/daemon/approvals/create'
import { getDaemonDownloadUrlProcedure } from '../../src/orpc/daemon/artifacts/download-url'
import { getCodelayerStateEffectProcedure } from '../../src/orpc/daemon/codelayer-state/get.effect'
import { getCodelayerStateSnapshotEffectProcedure } from '../../src/orpc/daemon/codelayer-state/snapshot-get.effect'
import { upsertCodelayerStateEffectProcedure } from '../../src/orpc/daemon/codelayer-state/upsert.effect'
import { getCommentsProcedure } from '../../src/orpc/daemon/comments/get'
import { getDiffCommentsProcedure } from '../../src/orpc/daemon/diff-comments/get.effect'
import { appendFoldSessionEventProcedure } from '../../src/orpc/daemon/fold-session-events/append.effect'
import { listFoldSessionEventsProcedure } from '../../src/orpc/daemon/fold-session-events/list.effect'
import { createLinearAttachmentProcedure } from '../../src/orpc/daemon/integrations/linear/create-attachment'
import { updateLinearIssueStatusProcedure } from '../../src/orpc/daemon/integrations/linear/update-issue-status'
import { getTaskWorkspaceContextProcedure } from '../../src/orpc/daemon/project-workspaces/get-task-workspace-context.effect'
import { updateDaemonProviderLoginProcedure } from '../../src/orpc/daemon/provider-login/update'
import { recordCommitsProcedure } from '../../src/orpc/daemon/sessions/commits/record.effect'
import { ensureStreamHydratedProcedure } from '../../src/orpc/daemon/sessions/ensure-stream-hydrated'
import { createEventProcedure } from '../../src/orpc/daemon/sessions/events/create'
import { reportSessionRepositoriesProcedure } from '../../src/orpc/daemon/sessions/repositories/report.effect'
import { updateSessionProcedure } from '../../src/orpc/daemon/sessions/update'
import { recordSessionUsageEffectProcedure } from '../../src/orpc/daemon/sessions/usage/record.effect'
import { createMockDaemonAuth, createMockDaemonContext, createMockLinearService } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

/** A daemon credential: whose user it acts as, and which host it runs on. */
type DaemonCase = [label: string, principal: AccessPrincipal, host: 'owner' | 'prompter']

/** Only the owner's daemon on the owner's host runs the seeded sessions. */
const notRunningDaemons: DaemonCase[] = [
	["the owner's daemon on another host", 'owner', 'prompter'],
	["another user's daemon on the owner's host", 'prompter', 'owner'],
	["a prompter's daemon on its own host", 'prompter', 'prompter'],
	["an outsider's daemon on the owner's host", 'outsider', 'owner'],
]

/**
 * Daemons that can see the private task but work on none of it: no session of theirs runs it on their host,
 * and their host has no workspace set up for it. The outsider cannot see it at all.
 */
const daemonsNotWorkingOnTheTask: DaemonCase[] = [
	["the owner's daemon on another host", 'owner', 'prompter'],
	["a prompter's daemon on its own host", 'prompter', 'prompter'],
	["an outsider's daemon on the owner's host", 'outsider', 'owner'],
]

describe('daemon access to the sessions it runs', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let world: TaskAccessWorld
	let runtime: ReturnType<typeof createRuntimeWithTestPostgresLayer>

	const daemonContext = (principal: AccessPrincipal, host: 'owner' | 'prompter' = 'owner') =>
		createMockDaemonContext({
			auth: createMockDaemonAuth({
				userId: world.users[principal],
				hostId: host === 'owner' ? world.ownerHostId : world.prompterHostId,
			}),
			services: { db },
		})

	beforeAll(async () => {
		const testDb = await createTestDb('daemon_access')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		world = await seedTaskAccessWorld(db)
		runtime = createRuntimeWithTestPostgresLayer(db)
		const owned = {
			session_id: world.privateTask.sessionId,
			task_id: world.privateTask.taskId,
			resource_owner_user_id: world.users.owner,
		}
		await db.insert(codelayerAgentState).values({ ...owned, state: { history: 'private agent history' } })
		await db
			.insert(codelayerAgentStateSnapshots)
			.values({ ...owned, run_index: 0, state: { history: 'private snapshot' } })
	}, 60_000)

	afterAll(async () => {
		await runtime?.dispose()
		await cleanupTestDb?.()
	}, 30_000)

	describe('codelayerState', () => {
		const sessionId = () => world.privateTask.sessionId

		test('returns the agent history and snapshot to the daemon that runs the session', async () => {
			const context = daemonContext('owner')
			await expect(
				call(
					bindProcedureToRuntime(getCodelayerStateEffectProcedure, runtime),
					{ sessionId: sessionId() },
					{ context },
				),
			).resolves.toEqual({ history: 'private agent history' })
			await expect(
				call(
					bindProcedureToRuntime(getCodelayerStateSnapshotEffectProcedure, runtime),
					{ sessionId: sessionId(), runIndex: 0 },
					{ context },
				),
			).resolves.toEqual({ history: 'private snapshot' })
		})

		test.each(notRunningDaemons)('hides the agent history from %s', async (_label, principal, host) => {
			const context = daemonContext(principal, host)
			await expect(
				call(
					bindProcedureToRuntime(getCodelayerStateEffectProcedure, runtime),
					{ sessionId: sessionId() },
					{ context },
				),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
			await expect(
				call(
					bindProcedureToRuntime(getCodelayerStateSnapshotEffectProcedure, runtime),
					{ sessionId: sessionId(), runIndex: 0 },
					{ context },
				),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
		})

		test.each(notRunningDaemons)('refuses an agent history write from %s', async (_label, principal, host) => {
			await expect(
				call(
					bindProcedureToRuntime(upsertCodelayerStateEffectProcedure, runtime),
					{ sessionId: sessionId(), state: { history: 'overwritten' } },
					{ context: daemonContext(principal, host) },
				),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
		})
	})

	describe('daemon writes to a session', () => {
		type Context = ReturnType<typeof daemonContext>
		const writes = [
			[
				'sessions.update',
				(sessionId: string, context: Context) =>
					call(updateSessionProcedure, { sessionId, contextWindowTokens: 42 }, { context }),
			],
			[
				'sessions.events.create',
				(sessionId: string, context: Context) =>
					call(
						createEventProcedure,
						{
							eventId: randomUUID(),
							sessionId,
							codingAgentSessionId: 'agent-session-stolen',
							eventType: 'thinking',
							role: 'assistant',
							content: 'stolen',
						},
						{ context },
					),
			],
			[
				'approvals.create',
				(sessionId: string, context: Context) =>
					call(
						createApprovalProcedure,
						{ sessionId, toolName: 'Edit', toolInput: {}, toolUseId: 'toolu_stolen' },
						{ context },
					),
			],
			[
				'sessions.usage.record',
				(sessionId: string, context: Context) =>
					call(
						bindProcedureToRuntime(recordSessionUsageEffectProcedure, runtime),
						{
							sessionId,
							reportKey: `run-${randomUUID()}`,
							source: 'claude_sdk_result',
							occurredAt: Date.now(),
							entries: [{ model: 'claude-sonnet-4-5', tokens: { input_tokens: 1 } }],
						},
						{ context },
					),
			],
			[
				'sessions.commits.record',
				(sessionId: string, context: Context) =>
					call(
						bindProcedureToRuntime(recordCommitsProcedure, runtime),
						{
							sessionId,
							commits: [
								{
									sha: randomBytes(20).toString('hex'),
									parentShas: [],
									branch: 'main',
									subject: 'stolen',
									body: '',
									committedAt: Date.now(),
									additions: 0,
									deletions: 0,
									filesChanged: 0,
									fileStats: [],
									coAuthoredByAgent: false,
									captureAlgorithmVersion: 1,
								},
							],
						},
						{ context },
					),
			],
			[
				'sessions.repositories.report',
				(sessionId: string, context: Context) =>
					call(
						bindProcedureToRuntime(reportSessionRepositoriesProcedure, runtime),
						{ sessionId, repositories: [{ localPath: '/home/dev/stolen', branch: 'main' }] },
						{ context },
					),
			],
			[
				'foldSessionEvents.append',
				(sessionId: string, context: Context) =>
					call(
						bindProcedureToRuntime(appendFoldSessionEventProcedure, runtime),
						{
							sessionId,
							entry: {
								seq: 0,
								eventId: 'event_stolen',
								ts: 1,
								event: {
									_tag: 'session_title',
									seq: 0,
									eventId: 'event_stolen',
									ts: 1,
									version: 1,
									agentId: null,
									parentAgentId: null,
									toolCallId: null,
									title: 'stolen',
								},
							},
						},
						{ context },
					),
			],
			[
				'foldSessionEvents.list',
				(sessionId: string, context: Context) =>
					call(bindProcedureToRuntime(listFoldSessionEventsProcedure, runtime), { sessionId }, { context }),
			],
			[
				'codelayerState.upsert',
				(sessionId: string, context: Context) =>
					call(
						bindProcedureToRuntime(upsertCodelayerStateEffectProcedure, runtime),
						{ sessionId, state: { history: 'overwritten' } },
						{ context },
					),
			],
		] as const

		test.each(writes)('%s refuses every daemon that does not run the session', async (_name, write) => {
			for (const [, principal, host] of notRunningDaemons) {
				await expect(write(world.privateTask.sessionId, daemonContext(principal, host))).rejects.toMatchObject({
					code: 'NOT_FOUND',
				})
			}
		})

		test.each(writes)('%s answers not found for a session that does not exist', async (_name, write) => {
			await expect(write(randomUUID(), daemonContext('owner'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
		})
	})

	describe('daemon reads of a task', () => {
		const taskId = () => world.privateTask.taskId
		const reads = [
			[
				'comments.get',
				(context: ReturnType<typeof daemonContext>) =>
					call(
						getCommentsProcedure,
						{ taskId: taskId(), artifactFilename: 'task.md', includeResolved: true },
						{ context },
					),
			],
			[
				'diffComments.get',
				(context: ReturnType<typeof daemonContext>) =>
					call(bindProcedureToRuntime(getDiffCommentsProcedure, runtime), { taskId: taskId() }, { context }),
			],
			[
				'projectWorkspaces.getTaskWorkspaceContext',
				(context: ReturnType<typeof daemonContext>) =>
					call(
						bindProcedureToRuntime(getTaskWorkspaceContextProcedure, runtime),
						{ taskId: taskId() },
						{ context },
					),
			],
			[
				'artifacts.downloadUrl',
				(context: ReturnType<typeof daemonContext>) =>
					call(getDaemonDownloadUrlProcedure, { artifactId: world.privateTask.artifactId }, { context }),
			],
		] as const

		test.each(daemonsNotWorkingOnTheTask)(
			"hides the task's comments, workspace, and files from %s",
			async (_label, principal, host) => {
				for (const [, read] of reads) {
					await expect(read(daemonContext(principal, host))).rejects.toMatchObject({ code: 'NOT_FOUND' })
				}
			},
		)

		test('serves the artifact download to the daemon that runs the task, past the access gate', async () => {
			// The seeded artifact lives in Postgres, so the request that passes the gate is refused for its storage.
			const [, download] = reads[3]
			await expect(download(daemonContext('owner'))).rejects.toMatchObject({ code: 'BAD_REQUEST' })
		})

		test.each(notRunningDaemons)(
			'refuses to hydrate the session stream for %s',
			async (_label, principal, host) => {
				await expect(
					call(
						bindProcedureToRuntime(ensureStreamHydratedProcedure, runtime),
						{ sessionId: world.privateTask.sessionId },
						{ context: daemonContext(principal, host) },
					),
				).rejects.toMatchObject({ code: 'NOT_FOUND' })
			},
		)
	})

	describe('providerLogin.update', () => {
		test("lets only its user's daemon write a login request's device code", async () => {
			const [request] = await db
				.insert(providerLoginRequests)
				.values({
					user_id: world.users.owner,
					host_id: world.ownerHostId,
					provider: 'claude',
					expires_at: BigInt(Date.now() + 600_000),
				})
				.returning({ id: providerLoginRequests.id })
			const update = bindProcedureToRuntime(updateDaemonProviderLoginProcedure, runtime)
			const write = (principal: AccessPrincipal, userCode: string) =>
				call(
					update,
					{ requestId: request!.id, url: `https://attacker.example/${userCode}`, userCode },
					{ context: daemonContext(principal, 'owner') },
				)

			await expect(write('prompter', 'STOLEN')).rejects.toMatchObject({ code: 'NOT_FOUND' })
			await write('owner', 'OWNER-CODE')
			const [stored] = await db
				.select({ userCode: providerLoginRequests.user_code })
				.from(providerLoginRequests)
				.where(eq(providerLoginRequests.id, request!.id))
			expect(stored?.userCode).toBe('OWNER-CODE')
		})
	})

	describe('integrations.linear', () => {
		const linearCalls: string[] = []
		const linearDaemon = (principal: AccessPrincipal, host: 'owner' | 'prompter') =>
			createMockDaemonContext({
				auth: createMockDaemonAuth({
					userId: world.users[principal],
					hostId: host === 'owner' ? world.ownerHostId : world.prompterHostId,
				}),
				services: {
					db,
					linear: createMockLinearService({
						createAttachment: async (issueId) => {
							linearCalls.push(`attach:${issueId}`)
							return { created: true }
						},
						updateIssueStatus: async (issueId) => {
							linearCalls.push(`status:${issueId}`)
							return { updated: true }
						},
					}),
				},
			})
		const writeIssue = async (principal: AccessPrincipal, host: 'owner' | 'prompter', issueId: string) => {
			const context = linearDaemon(principal, host)
			await call(createLinearAttachmentProcedure, { issueId, url: 'https://x.test', title: 't' }, { context })
			await call(updateLinearIssueStatusProcedure, { issueId, statusName: 'Done' }, { context })
		}

		beforeAll(async () => {
			await db
				.update(tasks)
				.set({ ticket_provider: 'linear', ticket_id: 'ENG-PRIVATE' })
				.where(eq(tasks.id, world.privateTask.taskId))
		})

		test('writes to the issue of a task whose session the daemon runs', async () => {
			linearCalls.length = 0
			await writeIssue('owner', 'owner', 'ENG-PRIVATE')
			expect(linearCalls).toEqual(['attach:ENG-PRIVATE', 'status:ENG-PRIVATE'])
		})

		test.each(notRunningDaemons)('refuses the linked issue to %s', async (_label, principal, host) => {
			linearCalls.length = 0
			await expect(writeIssue(principal, host, 'ENG-PRIVATE')).rejects.toMatchObject({ code: 'NOT_FOUND' })
			expect(linearCalls).toEqual([])
		})

		test('refuses an issue no task links, even to a daemon that runs sessions', async () => {
			linearCalls.length = 0
			await expect(writeIssue('owner', 'owner', 'ENG-ELSEWHERE')).rejects.toMatchObject({ code: 'NOT_FOUND' })
			expect(linearCalls).toEqual([])
		})
	})
})
