import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

import { artifacts } from '@openlayer/db/tables/artifacts'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { seedIdentity } from '@openlayer/identity/testing'
import { call } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { hash } from 'ohash'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { resolveSharedArtifactProcedure as liveResolveSharedArtifactProcedure } from '../../src/orpc/api/public/artifacts/resolve.effect'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('shared artifact resolver', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let runtime: ReturnType<typeof createRuntimeWithTestPostgresLayer>
	let procedure: typeof liveResolveSharedArtifactProcedure
	let taskId: string
	let artifactId: string
	const shareKey = randomUUID()
	const ownerId = 'shared-resolver-owner'
	const viewerId = 'shared-resolver-viewer'

	beforeAll(async () => {
		const testDb = await createTestDb('shared_artifact_resolve')
		cleanupTestDb = testDb.cleanup
		db = testDb.db

		const [task] = await db
			.insert(tasks)
			.values({
				name: 'Shared resolver task',
				resource_owner_user_id: ownerId,
				created_by: ownerId,
				default_working_directory: tmpdir(),
				setup_status: 'completed',
			})
			.returning()
		if (!task) throw new Error('Could not seed task')
		taskId = task.id

		await db.insert(taskOrganizationAcl).values({
			task_id: taskId,
			resource_owner_user_id: ownerId,
			permission_level: 'read',
			granted_by: ownerId,
		})

		const content = '# Shared resolver artifact'
		const [artifact] = await db
			.insert(artifacts)
			.values({
				task_id: taskId,
				resource_owner_user_id: ownerId,
				created_by: ownerId,
				file_name: 'shared-resolver.md',
				content,
				content_hash: hash(content),
				share_key: shareKey,
				share_enabled: true,
				public_permission: 'view',
			})
			.returning()
		if (!artifact) throw new Error('Could not seed artifact')
		artifactId = artifact.id

		await Effect.runPromise(
			seedIdentity(db, {
				users: [{ id: viewerId }],
				memberships: [{ user: viewerId }],
			}),
		)
		runtime = createRuntimeWithTestPostgresLayer(db)
		procedure = bindProcedureToRuntime(liveResolveSharedArtifactProcedure, runtime)
	}, 60_000)

	afterAll(async () => {
		await runtime?.dispose()
		await cleanupTestDb?.()
	}, 30_000)

	const context = (auth: ReturnType<typeof createMockApiAuth> | null) =>
		createMockApiContext({ auth, services: { db } })

	test('prefers ordinary member access over the capability', async () => {
		const result = await call(
			procedure,
			{ artifactId, shareKey },
			{
				context: context(
					createMockApiAuth({
						userId: viewerId,
					}),
				),
			},
		)
		expect(result).toEqual({ kind: 'authenticated', taskId, artifactId })
	})

	test('falls back to capability access for anonymous viewers', async () => {
		await expect(call(procedure, { artifactId, shareKey }, { context: context(null) })).resolves.toEqual({
			kind: 'public',
			permission: 'view',
		})
	})

	test('returns unavailable to anonymous viewers while the instance disallows public links', async () => {
		// Leave the artifact row shared so only the instance policy can deny access.
		await db.update(organizationSettings).set({ enable_creating_publicly_shareable_links: false })
		try {
			await expect(call(procedure, { artifactId, shareKey }, { context: context(null) })).resolves.toEqual({
				kind: 'unavailable',
			})
		} finally {
			await db.update(organizationSettings).set({ enable_creating_publicly_shareable_links: true })
		}
	})

	test('returns the same unavailable result for missing, wrong-key, and revoked artifacts', async () => {
		await expect(call(procedure, { artifactId }, { context: context(null) })).resolves.toEqual({
			kind: 'unavailable',
		})
		await expect(
			call(procedure, { artifactId, shareKey: 'wrong-key' }, { context: context(null) }),
		).resolves.toEqual({
			kind: 'unavailable',
		})
		await expect(
			call(procedure, { artifactId: randomUUID(), shareKey }, { context: context(null) }),
		).resolves.toEqual({ kind: 'unavailable' })

		await db
			.update(artifacts)
			.set({ share_enabled: false, public_permission: 'off' })
			.where(eq(artifacts.id, artifactId))
		await expect(call(procedure, { artifactId, shareKey }, { context: context(null) })).resolves.toEqual({
			kind: 'unavailable',
		})
	})
})
