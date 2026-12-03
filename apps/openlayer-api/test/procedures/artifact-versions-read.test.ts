import { randomUUID } from 'node:crypto'

import { describe, it } from '@effect/vitest'
import { artifactVersions } from '@openlayer/db/tables/artifact-versions'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { call } from '@orpc/server'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { hash } from 'ohash'
import { afterAll, beforeAll, expect } from 'vitest'

import { getArtifactProcedure as liveGetArtifactProcedure } from '../../src/orpc/api/artifacts/get.effect'
import { listArtifactsProcedure as liveListArtifactsProcedure } from '../../src/orpc/api/artifacts/list.effect'
import { getArtifactVersionProcedure as liveGetArtifactVersionProcedure } from '../../src/orpc/api/artifacts/versions-get.effect'
import { listArtifactVersionsProcedure as liveListArtifactVersionsProcedure } from '../../src/orpc/api/artifacts/versions-list.effect'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('artifact version reads', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let runtime: ReturnType<typeof createRuntimeWithTestPostgresLayer> | undefined
	let listArtifactVersionsProcedure: typeof liveListArtifactVersionsProcedure
	let getArtifactVersionProcedure: typeof liveGetArtifactVersionProcedure
	let listArtifactsProcedure: typeof liveListArtifactsProcedure
	let getArtifactProcedure: typeof liveGetArtifactProcedure

	const ownerUserId = 'user_artifact_versions_owner'
	const readerUserId = 'user_artifact_versions_reader'
	const strangerUserId = 'user_artifact_versions_stranger'
	let taskId: string
	let artifactId: string
	let deletedArtifactId: string
	let crossArtifactVersionId: string
	let oldestVersionId: string

	beforeAll(async () => {
		const testDb = await createTestDb('artifact_versions_read')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		runtime = createRuntimeWithTestPostgresLayer(db)
		listArtifactVersionsProcedure = bindProcedureToRuntime(liveListArtifactVersionsProcedure, runtime)
		getArtifactVersionProcedure = bindProcedureToRuntime(liveGetArtifactVersionProcedure, runtime)
		listArtifactsProcedure = bindProcedureToRuntime(liveListArtifactsProcedure, runtime)
		getArtifactProcedure = bindProcedureToRuntime(liveGetArtifactProcedure, runtime)

		const [task, secondTask] = await db
			.insert(tasks)
			.values([
				{
					name: 'versioned artifact task',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
				},
				{
					name: 'second versioned artifact task',
					resource_owner_user_id: ownerUserId,
					created_by: ownerUserId,
				},
			])
			.returning()
		if (!task || !secondTask) throw new Error('Failed to create tasks')
		taskId = task.id

		await db.insert(taskUserAcl).values({
			task_id: task.id,
			subject_user_id: readerUserId,
			resource_owner_user_id: ownerUserId,
			permission_level: 'read',
			granted_by: ownerUserId,
		})

		const [artifact, deletedArtifact, secondArtifact] = await db
			.insert(artifacts)
			.values([
				{
					task_id: task.id,
					resource_owner_user_id: ownerUserId,
					file_name: 'history.md',
					content: 'latest content',
					content_hash: hash('latest content'),
					created_by: ownerUserId,
					last_updated_at: 3000n,
				},
				{
					task_id: task.id,
					resource_owner_user_id: ownerUserId,
					file_name: 'deleted.md',
					content: 'deleted latest',
					content_hash: hash('deleted latest'),
					created_by: ownerUserId,
					is_deleted: true,
				},
				{
					task_id: secondTask.id,
					resource_owner_user_id: ownerUserId,
					file_name: 'second.md',
					content: 'second latest',
					content_hash: hash('second latest'),
					created_by: ownerUserId,
				},
			])
			.returning()
		if (!artifact || !deletedArtifact || !secondArtifact) {
			throw new Error('Failed to create artifacts')
		}
		artifactId = artifact.id
		deletedArtifactId = deletedArtifact.id

		const [oldestVersion, newestVersion, crossArtifactVersion] = await db
			.insert(artifactVersions)
			.values([
				{
					artifact_id: artifact.id,
					task_id: task.id,
					resource_owner_user_id: ownerUserId,
					content: 'version one content',
					content_hash: hash('version one content'),
					created_by: ownerUserId,
					created_at: 1000n,
					version_number: 1,
				},
				{
					artifact_id: artifact.id,
					task_id: task.id,
					resource_owner_user_id: ownerUserId,
					content: 'version two content',
					content_hash: hash('version two content'),
					created_by: ownerUserId,
					created_at: 2000n,
					version_number: 2,
				},
				{
					artifact_id: secondArtifact.id,
					task_id: secondTask.id,
					resource_owner_user_id: ownerUserId,
					content: 'cross artifact content',
					content_hash: hash('cross artifact content'),
					created_by: ownerUserId,
					version_number: 1,
				},
			])
			.returning()
		if (!oldestVersion || !newestVersion || !crossArtifactVersion) throw new Error('Failed to create versions')
		oldestVersionId = oldestVersion.id
		crossArtifactVersionId = crossArtifactVersion.id
	}, 60000)

	afterAll(async () => {
		await runtime?.dispose()
		await cleanupTestDb?.()
	}, 30000)

	function context(userId = ownerUserId) {
		return createMockApiContext({
			auth: createMockApiAuth({
				userId,
			}),
			services: { db },
		})
	}

	it.effect('lists archives newest-first and keeps live content out of metadata', () =>
		Effect.gen(function* () {
			const result = yield* Effect.promise(() =>
				call(listArtifactVersionsProcedure, { artifactId }, { context: context() }),
			)

			expect(result.latest).toEqual({
				kind: 'latest',
				id: 'latest',
				label: 'Latest',
				contentHash: hash('latest content'),
				createdAt: 3000,
			})
			expect(result.archived.map((version) => version.versionNumber)).toEqual([2, 1])
			expect(result.archived.map((version) => version.label)).toEqual(['Version 2', 'Version 1'])
			expect('content' in result.latest).toBe(false)
			expect(result.archived.every((version) => !('content' in version))).toBe(true)
		}),
	)

	it.effect('gets one authorized archived version with exact content', () =>
		Effect.gen(function* () {
			const result = yield* Effect.promise(() =>
				call(
					getArtifactVersionProcedure,
					{ artifactId, versionId: oldestVersionId },
					{ context: context(readerUserId) },
				),
			)

			expect(result).toMatchObject({
				kind: 'archived',
				label: 'Version 1',
				versionNumber: 1,
				content: 'version one content',
				contentHash: hash('version one content'),
			})
		}),
	)

	it.effect('rejects missing, deleted, and unauthorized parent artifacts', () =>
		Effect.promise(async () => {
			await expect(
				call(listArtifactVersionsProcedure, { artifactId: randomUUID() }, { context: context() }),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
			await expect(
				call(listArtifactVersionsProcedure, { artifactId: deletedArtifactId }, { context: context() }),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
			await expect(
				call(listArtifactVersionsProcedure, { artifactId }, { context: context(strangerUserId) }),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
		}),
	)

	it.effect('rejects cross-artifact version ids and missing versions', () =>
		Effect.promise(async () => {
			await expect(
				call(
					getArtifactVersionProcedure,
					{ artifactId, versionId: crossArtifactVersionId },
					{ context: context() },
				),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
			await expect(
				call(getArtifactVersionProcedure, { artifactId, versionId: randomUUID() }, { context: context() }),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
		}),
	)

	it.effect('lists and reads live artifacts for a reader, and hides them from a stranger', () =>
		Effect.promise(async () => {
			// Given a task shared read-only with the reader and not at all with the stranger
			// When each lists and opens its artifact
			// Then the reader sees the live content and the stranger gets NOT_FOUND, as if the task did not exist
			const listed = await call(listArtifactsProcedure, { taskId }, { context: context(readerUserId) })
			expect(listed.artifacts.map((artifact) => artifact.fileName)).toEqual(['history.md'])
			expect(
				await call(
					getArtifactProcedure,
					{ taskId, fileName: 'history.md' },
					{ context: context(readerUserId) },
				),
			).toMatchObject({ storageType: 'postgres', content: 'latest content' })

			await expect(
				call(listArtifactsProcedure, { taskId }, { context: context(strangerUserId) }),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
			await expect(
				call(getArtifactProcedure, { taskId, fileName: 'history.md' }, { context: context(strangerUserId) }),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
		}),
	)

	it.effect('hides an archived version from a stranger', () =>
		Effect.promise(async () => {
			await expect(
				call(
					getArtifactVersionProcedure,
					{ artifactId, versionId: oldestVersionId },
					{ context: context(strangerUserId) },
				),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
		}),
	)
})
