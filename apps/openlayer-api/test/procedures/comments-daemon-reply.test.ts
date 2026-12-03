import { randomUUID } from 'node:crypto'

import { artifactComments } from '@openlayer/db/tables/artifact-comments'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { call } from '@orpc/server'
import { and, eq, inArray } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { getUserSettingsEffectProcedure } from '../../src/orpc/api/auth/user/settings-get.effect'
import { createCommentProcedure } from '../../src/orpc/api/comments/create'
import { resolveCommentProcedure } from '../../src/orpc/api/comments/resolve'
import { upsertArtifactProcedure } from '../../src/orpc/daemon/artifacts/upsert'
import { replyCommentProcedure } from '../../src/orpc/daemon/comments/reply'
import { createMockApiAuth, createMockApiContext, createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { bindProcedureToRuntime } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('daemon/comments/reply', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase

	const userId = 'user_comments_daemon_reply'
	const hostId = randomUUID()

	let taskId: string
	let artifactId: string
	const artifactFilename = 'daemon-reply-test.md'

	beforeAll(async () => {
		const testDb = await createTestDb('comments_daemon_reply')
		cleanupTestDb = testDb.cleanup
		db = testDb.db

		const [task] = await db
			.insert(tasks)
			.values({
				name: 'daemon reply test task',
				resource_owner_user_id: userId,
				created_by: userId,
			})
			.returning()

		if (!task) throw new Error('Unable to insert task for setup')
		taskId = task.id
		await db.insert(sessions).values({
			task_id: taskId,
			resource_owner_user_id: userId,
			created_by: userId,
			host_id: hostId,
			working_directory: '/tmp',
			status: 'ready_for_input',
		})

		const daemonAuth = createMockDaemonAuth({ userId, hostId })
		const artifactResult = await call(
			upsertArtifactProcedure,
			{ taskId, fileName: artifactFilename, content: '# Daemon Reply Test' },
			{
				context: createMockDaemonContext({ auth: daemonAuth, services: { db } }),
			},
		)
		artifactId = artifactResult.artifactId
	}, 60000)

	afterAll(async () => {
		await cleanupTestDb?.()
	}, 30000)

	function makeApiContext(uid = userId) {
		return createMockApiContext({
			auth: createMockApiAuth({ userId: uid }),
			services: { db },
		})
	}

	/** A daemon acts on a task's comments only while it runs one of the task's sessions for its user. */
	async function runSessionOf(sessionTaskId: string, sessionUserId: string, resourceOwnerUserId: string) {
		await db.insert(sessions).values({
			task_id: sessionTaskId,
			resource_owner_user_id: resourceOwnerUserId,
			created_by: sessionUserId,
			host_id: hostId,
			working_directory: '/tmp',
			status: 'ready_for_input',
		})
	}

	function makeDaemonContext(uid = userId) {
		return createMockDaemonContext({
			auth: createMockDaemonAuth({ userId: uid, hostId }),
			services: { db },
		})
	}

	async function createComment(contentText: string, replyToCommentId?: string) {
		const result = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText,
				...(replyToCommentId ? { replyToCommentId } : {}),
			},
			{ context: makeApiContext() },
		)

		return result.commentId
	}

	test('replying with a truncated reply ID normalizes to root and reopens the thread', async () => {
		const rootId = await createComment('Root comment')
		const childId = await createComment('First reply', rootId)

		await call(resolveCommentProcedure, { commentId: rootId, isResolved: true }, { context: makeApiContext() })

		const replyResult = await call(
			replyCommentProcedure,
			{
				taskId,
				artifactFilename,
				truncatedCommentId: childId.slice(-8),
				contentText: 'New daemon reply',
			},
			{ context: makeDaemonContext() },
		)

		expect(replyResult.success).toBe(true)
		expect(replyResult.parentCommentId).toBe(rootId)

		const rows = await db
			.select({
				id: artifactComments.id,
				reply_to_comment_id: artifactComments.reply_to_comment_id,
				is_resolved: artifactComments.is_resolved,
				resolved_by_user_id: artifactComments.resolved_by_user_id,
				created_by_agent: artifactComments.created_by_agent,
			})
			.from(artifactComments)
			.where(inArray(artifactComments.id, [rootId, childId, replyResult.commentId]))

		expect(rows).toHaveLength(3)
		expect(rows.every((row) => row.is_resolved === false)).toBe(true)
		expect(
			rows.filter((row) => row.id !== replyResult.commentId).every((row) => row.resolved_by_user_id === null),
		).toBe(true)

		const insertedReply = rows.find((row) => row.id === replyResult.commentId)
		expect(insertedReply?.reply_to_comment_id).toBe(rootId)
		expect(insertedReply?.created_by_agent).toBe(true)
	})

	test('records collaboration through API root and agent-reply paths and exposes it through settings-get', async () => {
		const artifactOwnerUserId = userId
		const collaboratorUserId = 'daemon-reply-collaborator'
		const planningFilename = '03-prd-daemon-reply.md'
		const [planningArtifact] = await db
			.insert(artifacts)
			.values({
				task_id: taskId,
				resource_owner_user_id: artifactOwnerUserId,
				created_by: artifactOwnerUserId,
				file_name: planningFilename,
				frontmatter: { type: 'design-prd' },
				content: '# Planning artifact',
				content_hash: 'daemon-reply-planning-artifact',
			})
			.returning()
		if (!planningArtifact) throw new Error('Unable to seed planning artifact')
		await db.insert(taskUserAcl).values({
			task_id: taskId,
			subject_user_id: collaboratorUserId,
			resource_owner_user_id: artifactOwnerUserId,
			permission_level: 'edit',
			granted_by: artifactOwnerUserId,
		})
		await runSessionOf(taskId, collaboratorUserId, artifactOwnerUserId)

		const root = await call(
			createCommentProcedure,
			{ artifactId: planningArtifact.id, contentText: 'Human API feedback' },
			{ context: makeApiContext(collaboratorUserId) },
		)
		const ownerContext = makeApiContext(artifactOwnerUserId)
		const getOwnerSettings = bindProcedureToRuntime(
			getUserSettingsEffectProcedure,
			ownerContext.services.effectRuntime,
		)
		const settingsAfterHumanComment = await call(getOwnerSettings, {}, { context: ownerContext })
		expect(settingsAfterHumanComment.userSettings.firstInboundCommentReceivedAt).toBeTypeOf('number')

		const reply = await call(
			replyCommentProcedure,
			{
				taskId,
				artifactFilename: planningFilename,
				truncatedCommentId: root.commentId.slice(-8),
				contentText: 'Agent API feedback',
			},
			{ context: makeDaemonContext(collaboratorUserId) },
		)
		const settingsResult = await call(getOwnerSettings, {}, { context: ownerContext })
		const [replyRow] = await db.select().from(artifactComments).where(eq(artifactComments.id, reply.commentId))

		expect(replyRow).toMatchObject({
			artifact_id: planningArtifact.id,
			created_by_user_id: collaboratorUserId,
			created_by_agent: true,
			reply_to_comment_id: root.commentId,
		})
		expect(settingsResult.userSettings.firstInboundCommentReceivedAt).toBeTypeOf('number')
		expect(settingsResult.userSettings.firstInboundCommentReceivedAt).not.toBeNull()
		await ownerContext.services.effectRuntime.dispose()
	})

	test('covers the aggregate live-write matrix across every planning type and identity', async () => {
		const taskOwnerUserId = 'aggregate-task-owner'
		const artifactOwnerUserId = 'aggregate-artifact-owner'
		const artifactCreatorUserId = 'aggregate-artifact-creator'
		const collaboratorUserId = 'aggregate-collaborator'
		const [aggregateTask] = await db
			.insert(tasks)
			.values({
				name: 'Aggregate collaboration task',
				resource_owner_user_id: taskOwnerUserId,
				created_by: artifactCreatorUserId,
			})
			.returning()
		if (!aggregateTask) throw new Error('Unable to seed aggregate task')
		await db.insert(taskUserAcl).values(
			[artifactOwnerUserId, collaboratorUserId].map((subjectUserId) => ({
				task_id: aggregateTask.id,
				subject_user_id: subjectUserId,
				resource_owner_user_id: taskOwnerUserId,
				permission_level: 'edit' as const,
				granted_by: taskOwnerUserId,
			})),
		)
		await runSessionOf(aggregateTask.id, artifactOwnerUserId, taskOwnerUserId)
		await runSessionOf(aggregateTask.id, collaboratorUserId, taskOwnerUserId)
		const planningCases = [
			{ type: 'design-discussion', fileName: 'aggregate-discussion.md', kind: 'comment' as const },
			{ type: 'design-prd', fileName: 'aggregate-prd.md', kind: 'deletion' as const },
			{ type: 'design-tdd', fileName: 'aggregate-tdd.md', kind: 'approval' as const },
			{ type: 'structure-outline', fileName: 'aggregate-outline.md', kind: 'comment' as const },
		]
		const aggregateArtifacts = await db
			.insert(artifacts)
			.values(
				planningCases.map((planningCase, index) => ({
					task_id: aggregateTask.id,
					resource_owner_user_id: artifactOwnerUserId,
					created_by: artifactCreatorUserId,
					file_name: planningCase.fileName,
					frontmatter: { type: planningCase.type },
					content: '# Aggregate collaboration',
					content_hash: `aggregate-collaboration-${index}`,
				})),
			)
			.returning()
		const ownerApiContext = makeApiContext(artifactOwnerUserId)
		const collaboratorApiContext = makeApiContext(collaboratorUserId)
		const ownerDaemonContext = makeDaemonContext(artifactOwnerUserId)
		const collaboratorDaemonContext = makeDaemonContext(collaboratorUserId)
		const getOwnerSettings = bindProcedureToRuntime(
			getUserSettingsEffectProcedure,
			ownerApiContext.services.effectRuntime,
		)

		try {
			for (const [index, artifact] of aggregateArtifacts.entries()) {
				await db
					.update(userSettings)
					.set({ first_inbound_comment_received_at: null })
					.where(eq(userSettings.user_id, artifactOwnerUserId))
				const selfRoot = await call(
					createCommentProcedure,
					{
						artifactId: artifact.id,
						contentText: 'Self feedback does not qualify',
						kind: planningCases[index]?.kind,
					},
					{ context: ownerApiContext },
				)
				const selfChild = await call(
					createCommentProcedure,
					{
						artifactId: artifact.id,
						contentText: 'Nested self feedback',
						replyToCommentId: selfRoot.commentId,
					},
					{ context: ownerApiContext },
				)
				const ownAgentReply = await call(
					replyCommentProcedure,
					{
						taskId: aggregateTask.id,
						artifactFilename: planningCases[index]?.fileName ?? '',
						truncatedCommentId: selfChild.commentId.slice(-8),
						contentText: 'Own agent feedback does not qualify',
					},
					{ context: ownerDaemonContext },
				)
				expect(ownAgentReply.parentCommentId).toBe(selfRoot.commentId)
				let ownerSettings = await call(getOwnerSettings, {}, { context: ownerApiContext })
				expect(ownerSettings.userSettings.firstInboundCommentReceivedAt).toBeNull()

				const humanRoot = await call(
					createCommentProcedure,
					{
						artifactId: artifact.id,
						contentText: 'Cross-user human feedback qualifies',
						kind: planningCases[index]?.kind,
					},
					{ context: collaboratorApiContext },
				)
				ownerSettings = await call(getOwnerSettings, {}, { context: ownerApiContext })
				expect(ownerSettings.userSettings.firstInboundCommentReceivedAt).toBeTypeOf('number')
				await db
					.update(userSettings)
					.set({ first_inbound_comment_received_at: null })
					.where(eq(userSettings.user_id, artifactOwnerUserId))
				const agentReply = await call(
					replyCommentProcedure,
					{
						taskId: aggregateTask.id,
						artifactFilename: planningCases[index]?.fileName ?? '',
						truncatedCommentId: humanRoot.commentId.slice(-8),
						contentText: 'Cross-user agent feedback qualifies',
					},
					{ context: collaboratorDaemonContext },
				)
				ownerSettings = await call(getOwnerSettings, {}, { context: ownerApiContext })
				expect(ownerSettings.userSettings.firstInboundCommentReceivedAt).toBeTypeOf('number')
				const [agentReplyRow] = await db
					.select()
					.from(artifactComments)
					.where(eq(artifactComments.id, agentReply.commentId))
				expect(agentReplyRow).toMatchObject({
					artifact_id: artifact.id,
					created_by_user_id: collaboratorUserId,
					created_by_agent: true,
					reply_to_comment_id: humanRoot.commentId,
				})
			}

			const taskOwnerSettings = await db
				.select()
				.from(userSettings)
				.where(eq(userSettings.user_id, taskOwnerUserId))
			expect(taskOwnerSettings).toHaveLength(0)
		} finally {
			await Promise.all([
				ownerApiContext.services.effectRuntime.dispose(),
				collaboratorApiContext.services.effectRuntime.dispose(),
				ownerDaemonContext.services.effectRuntime.dispose(),
				collaboratorDaemonContext.services.effectRuntime.dispose(),
			])
		}
	})

	test.each<['read' | 'comment' | 'edit', boolean]>([
		['read', true],
		['comment', true],
		['edit', false],
	])(
		'refuses the daemon of a member with a %s grant (runs a session: %s) as not found',
		async (permissionLevel, runsSession) => {
			// Given a member whose daemon either cannot prompt the task or runs none of its sessions
			const memberId = `daemon-reply-${permissionLevel}-member`
			await db.insert(taskUserAcl).values({
				task_id: taskId,
				subject_user_id: memberId,
				resource_owner_user_id: userId,
				permission_level: permissionLevel,
				granted_by: userId,
			})
			if (runsSession) await runSessionOf(taskId, memberId, userId)
			const rootId = await createComment(`Root for the ${permissionLevel} member`)

			// When that daemon replies
			const replying = call(
				replyCommentProcedure,
				{ taskId, artifactFilename, truncatedCommentId: rootId.slice(-8), contentText: 'Agent reply' },
				{ context: makeDaemonContext(memberId) },
			)

			// Then the task is not found and no reply is written
			await expect(replying).rejects.toMatchObject({ code: 'NOT_FOUND' })
			expect(
				await db.select().from(artifactComments).where(eq(artifactComments.reply_to_comment_id, rootId)),
			).toEqual([])
		},
	)

	test('rejects ambiguous truncated IDs', async () => {
		const suffix = randomUUID().slice(-12)
		const firstCommentId = `${randomUUID().slice(0, 24)}${suffix}`
		const secondCommentId = `${randomUUID().slice(0, 24)}${suffix}`

		await db.insert(artifactComments).values([
			{
				id: firstCommentId,
				resource_owner_user_id: userId,
				task_id: taskId,
				created_by_user_id: userId,
				artifact_id: artifactId,
				content_text: 'First ambiguous root',
			},
			{
				id: secondCommentId,
				resource_owner_user_id: userId,
				task_id: taskId,
				created_by_user_id: userId,
				artifact_id: artifactId,
				content_text: 'Second ambiguous root',
			},
		])

		await expect(
			call(
				replyCommentProcedure,
				{
					taskId,
					artifactFilename,
					truncatedCommentId: suffix,
					contentText: 'This should fail',
				},
				{ context: makeDaemonContext() },
			),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' })

		const matchingRows = await db
			.select({ id: artifactComments.id })
			.from(artifactComments)
			.where(inArray(artifactComments.id, [firstCommentId, secondCommentId]))

		expect(matchingRows).toHaveLength(2)
	})

	test('rejects missing truncated parent IDs', async () => {
		await expect(
			call(
				replyCommentProcedure,
				{
					taskId,
					artifactFilename,
					truncatedCommentId: 'deadbeef',
					contentText: 'Missing parent',
				},
				{ context: makeDaemonContext() },
			),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })

		const [missingReply] = await db
			.select()
			.from(artifactComments)
			.where(eq(artifactComments.content_text, 'Missing parent'))

		expect(missingReply).toBeUndefined()
	})
})
