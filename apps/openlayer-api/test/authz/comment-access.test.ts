import { randomUUID } from 'node:crypto'

import { artifactComments } from '@openlayer/db/tables/artifact-comments'
import { diffComments } from '@openlayer/db/tables/diff-comments'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { seedTaskAccessWorld, type TaskAccessWorld } from '@openlayer/test-fixtures/task-access-world'
import { call } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createCommentProcedure } from '../../src/orpc/api/comments/create'
import { deleteCommentProcedure as liveDeleteComment } from '../../src/orpc/api/comments/delete.effect'
import { editCommentProcedure as liveEditComment } from '../../src/orpc/api/comments/edit.effect'
import { resolveCommentProcedure } from '../../src/orpc/api/comments/resolve'
import { resolveAllCommentsProcedure } from '../../src/orpc/api/comments/resolve-all'
import { resolveBatchCommentsProcedure as liveResolveBatchComments } from '../../src/orpc/api/comments/resolve-batch.effect'
import { createDiffCommentProcedure as liveCreateDiffComment } from '../../src/orpc/api/diff-comments/create.effect'
import { deleteDiffCommentProcedure as liveDeleteDiffComment } from '../../src/orpc/api/diff-comments/delete.effect'
import { editDiffCommentProcedure as liveEditDiffComment } from '../../src/orpc/api/diff-comments/edit.effect'
import { replyDiffCommentProcedure as liveReplyDiffComment } from '../../src/orpc/api/diff-comments/reply.effect'
import { resolveBatchDiffCommentsProcedure as liveResolveBatchDiffComments } from '../../src/orpc/api/diff-comments/resolve-batch.effect'
import { resolveDiffCommentProcedure as liveResolveDiffComment } from '../../src/orpc/api/diff-comments/resolve.effect'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

/** The access world's principals, plus a member holding a `comment` grant on the private task. */
type Principal = 'owner' | 'prompter' | 'commenter' | 'viewer' | 'outsider'
type Outcome = 'allowed' | 'FORBIDDEN' | 'NOT_FOUND'

const diffAnchor = {
	v: 1 as const,
	repoId: 'repo',
	path: 'src/file.ts',
	patchHash: 'patch',
	start: { side: 'new' as const, line: 1 },
	end: { side: 'new' as const, line: 1 },
}

const artifactAnchor = {
	v: 2 as const,
	scope: 'block' as const,
	selectedText: 'Block',
	start: { blockType: 'paragraph', blockText: 'Block', previousBlockText: null, nextBlockText: null, offset: 0 },
	end: { blockType: 'paragraph', blockText: 'Block', previousBlockText: null, nextBlockText: null, offset: 5 },
}

async function expectOutcome(result: Promise<unknown>, outcome: Outcome) {
	if (outcome === 'allowed') await expect(result).resolves.toMatchObject({ success: true })
	else await expect(result).rejects.toMatchObject({ code: outcome })
}

describe('commenting on a shared task', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let world: TaskAccessWorld
	let runtime: ReturnType<typeof createRuntimeWithTestPostgresLayer>
	let users: Record<Principal, string>

	const context = (principal: Principal) =>
		createMockApiContext({ auth: createMockApiAuth({ userId: users[principal] }), services: { db } })

	beforeAll(async () => {
		const testDb = await createTestDb('comment_access')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		world = await seedTaskAccessWorld(db)
		runtime = createRuntimeWithTestPostgresLayer(db)
		users = { ...world.users, commenter: `commenter_${randomUUID().slice(0, 8)}` }
		await db.insert(taskUserAcl).values({
			task_id: world.privateTask.taskId,
			subject_user_id: users.commenter,
			resource_owner_user_id: users.owner,
			permission_level: 'comment',
			granted_by: users.owner,
		})
	}, 60_000)

	afterAll(async () => {
		await runtime?.dispose()
		await cleanupTestDb?.()
	}, 30_000)

	/** A thread the author started on the private task, possibly back when their grant allowed it. */
	async function diffThread(author: Principal) {
		const [row] = await db
			.insert(diffComments)
			.values({
				resource_owner_user_id: users.owner,
				task_id: world.privateTask.taskId,
				created_by_user_id: users[author],
				content_text: `thread by ${author}`,
				anchor_json: diffAnchor,
			})
			.returning({ id: diffComments.id })
		return row!.id
	}

	async function artifactThread(author: Principal) {
		const [row] = await db
			.insert(artifactComments)
			.values({
				resource_owner_user_id: users.owner,
				task_id: world.privateTask.taskId,
				artifact_id: world.privateTask.artifactId,
				created_by_user_id: users[author],
				content_text: `thread by ${author}`,
				anchor_json: artifactAnchor,
			})
			.returning({ id: artifactComments.id })
		return row!.id
	}

	describe('diff comments', () => {
		test.each<[Principal, Outcome]>([
			['owner', 'allowed'],
			['prompter', 'allowed'],
			['commenter', 'allowed'],
			['viewer', 'FORBIDDEN'],
			['outsider', 'NOT_FOUND'],
		])('the %s starting and replying to a thread: %s', async (principal, outcome) => {
			const created = call(
				bindProcedureToRuntime(liveCreateDiffComment, runtime),
				{ taskId: world.privateTask.taskId, contentText: `from ${principal}`, anchor: diffAnchor },
				{ context: context(principal) },
			)
			await expectOutcome(created, outcome)
			const replied = call(
				bindProcedureToRuntime(liveReplyDiffComment, runtime),
				{ taskId: world.privateTask.taskId, rootCommentId: await diffThread('owner'), contentText: 'reply' },
				{ context: context(principal) },
			)
			await expectOutcome(replied, outcome)
		})

		test('a commenter edits and deletes their own comment', async () => {
			const commentId = await diffThread('commenter')
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveEditDiffComment, runtime),
					{ commentId, contentText: 'edited' },
					{ context: context('commenter') },
				),
				'allowed',
			)
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveDeleteDiffComment, runtime),
					{ commentId },
					{ context: context('commenter') },
				),
				'allowed',
			)
		})

		test('a reader can no longer edit or delete a comment they wrote', async () => {
			// Given a comment the viewer wrote, when they edit or delete it with only a read grant, then both are forbidden
			const commentId = await diffThread('viewer')
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveEditDiffComment, runtime),
					{ commentId, contentText: 'edited' },
					{ context: context('viewer') },
				),
				'FORBIDDEN',
			)
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveDeleteDiffComment, runtime),
					{ commentId },
					{ context: context('viewer') },
				),
				'FORBIDDEN',
			)
			const [row] = await db.select().from(diffComments).where(eq(diffComments.id, commentId))
			expect(row).toMatchObject({ content_text: 'thread by viewer', is_deleted: false })
		})

		test.each<[Principal, Principal, Outcome]>([
			['commenter', 'commenter', 'allowed'],
			['commenter', 'owner', 'FORBIDDEN'],
			['viewer', 'viewer', 'FORBIDDEN'],
			['prompter', 'owner', 'allowed'],
			['owner', 'commenter', 'allowed'],
			['outsider', 'owner', 'NOT_FOUND'],
		])('the %s resolving and reopening a thread the %s started: %s', async (principal, author, outcome) => {
			const commentId = await diffThread(author)
			const resolve = (isResolved: boolean) =>
				call(
					bindProcedureToRuntime(liveResolveDiffComment, runtime),
					{ commentId, isResolved },
					{ context: context(principal) },
				)
			await expectOutcome(resolve(true), outcome)
			const [row] = await db.select().from(diffComments).where(eq(diffComments.id, commentId))
			expect(row?.is_resolved).toBe(outcome === 'allowed')
			await expectOutcome(resolve(false), outcome)
		})

		test.each<[Principal, Outcome]>([
			['owner', 'allowed'],
			['prompter', 'allowed'],
			['commenter', 'FORBIDDEN'],
			['viewer', 'FORBIDDEN'],
			['outsider', 'NOT_FOUND'],
		])('the %s batch resolving threads, including their own: %s', async (principal, outcome) => {
			const author = principal === 'outsider' ? 'owner' : principal
			const rootCommentIds = [await diffThread(author), await diffThread('owner')]
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveResolveBatchDiffComments, runtime),
					{ taskId: world.privateTask.taskId, rootCommentIds },
					{ context: context(principal) },
				),
				outcome,
			)
		})
	})

	describe('artifact comments', () => {
		test.each<[Principal, Outcome]>([
			['owner', 'allowed'],
			['prompter', 'allowed'],
			['commenter', 'allowed'],
			['viewer', 'FORBIDDEN'],
			['outsider', 'NOT_FOUND'],
		])('the %s commenting and replying on an artifact: %s', async (principal, outcome) => {
			const artifactId = world.privateTask.artifactId
			await expectOutcome(
				call(createCommentProcedure, { artifactId, contentText: 'comment' }, { context: context(principal) }),
				outcome,
			)
			const replyToCommentId = await artifactThread('owner')
			await expectOutcome(
				call(
					createCommentProcedure,
					{ artifactId, contentText: 'reply', replyToCommentId },
					{ context: context(principal) },
				),
				outcome,
			)
		})

		test('a commenter edits and deletes their own comment', async () => {
			const commentId = await artifactThread('commenter')
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveEditComment, runtime),
					{ commentId, contentText: 'edited' },
					{ context: context('commenter') },
				),
				'allowed',
			)
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveDeleteComment, runtime),
					{ commentId },
					{ context: context('commenter') },
				),
				'allowed',
			)
		})

		test('a reader can no longer edit or delete a comment they wrote', async () => {
			// Given a comment the viewer wrote, when they edit or delete it with only a read grant, then both are forbidden
			const commentId = await artifactThread('viewer')
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveEditComment, runtime),
					{ commentId, contentText: 'edited' },
					{ context: context('viewer') },
				),
				'FORBIDDEN',
			)
			await expectOutcome(
				call(bindProcedureToRuntime(liveDeleteComment, runtime), { commentId }, { context: context('viewer') }),
				'FORBIDDEN',
			)
			const [row] = await db.select().from(artifactComments).where(eq(artifactComments.id, commentId))
			expect(row).toMatchObject({ content_text: 'thread by viewer', is_deleted: false })
		})

		test.each<[Principal, Principal, Outcome]>([
			['commenter', 'commenter', 'allowed'],
			['commenter', 'owner', 'FORBIDDEN'],
			['viewer', 'viewer', 'FORBIDDEN'],
			['prompter', 'owner', 'allowed'],
			['owner', 'commenter', 'allowed'],
			['outsider', 'owner', 'NOT_FOUND'],
		])('the %s resolving and reopening a thread the %s started: %s', async (principal, author, outcome) => {
			const commentId = await artifactThread(author)
			const resolve = (isResolved: boolean) =>
				call(resolveCommentProcedure, { commentId, isResolved }, { context: context(principal) })
			await expectOutcome(resolve(true), outcome)
			const [row] = await db.select().from(artifactComments).where(eq(artifactComments.id, commentId))
			expect(row?.is_resolved).toBe(outcome === 'allowed')
			await expectOutcome(resolve(false), outcome)
		})

		test.each<[Principal, Outcome]>([
			['owner', 'allowed'],
			['prompter', 'allowed'],
			['commenter', 'FORBIDDEN'],
			['viewer', 'FORBIDDEN'],
			['outsider', 'NOT_FOUND'],
		])('the %s batch resolving and resolving every thread: %s', async (principal, outcome) => {
			const artifactId = world.privateTask.artifactId
			const author = principal === 'outsider' ? 'owner' : principal
			const rootCommentIds = [await artifactThread(author), await artifactThread('owner')]
			await expectOutcome(
				call(
					bindProcedureToRuntime(liveResolveBatchComments, runtime),
					{ artifactId, rootCommentIds },
					{ context: context(principal) },
				),
				outcome,
			)
			await expectOutcome(
				call(resolveAllCommentsProcedure, { artifactId }, { context: context(principal) }),
				outcome,
			)
		})
	})
})
