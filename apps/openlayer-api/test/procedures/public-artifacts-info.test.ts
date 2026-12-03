import { randomUUID } from 'node:crypto'

import { artifacts } from '@openlayer/db/tables/artifacts'
import { call, ORPCError } from '@orpc/server'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { hash } from 'ohash'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { artifactInfoProcedure } from '../../src/orpc/api/public/artifacts/info'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

const uuid = () => randomUUID() as `${string}-${string}-${string}-${string}-${string}`

describe('public artifacts info', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let artifactId: string

	beforeAll(async () => {
		const testDb = await createTestDb('public_artifacts_info')
		cleanupTestDb = testDb.cleanup
		db = testDb.db

		const content = '# Private artifact'
		const [artifact] = await db
			.insert(artifacts)
			.values({
				resource_owner_user_id: 'artifact-owner',
				file_name: 'private.md',
				content,
				content_hash: hash(content),
				created_by: 'artifact-owner',
			})
			.returning()
		if (!artifact) throw new Error('Failed to create artifact')
		artifactId = artifact.id
	}, 60000)

	afterAll(async () => {
		await cleanupTestDb?.()
	}, 30000)

	const makeContext = (auth: ReturnType<typeof createMockApiAuth> | null, requestIp: string = randomUUID()) => ({
		...createMockApiContext({ auth, services: { db } }),
		requestIp,
	})

	test('throws NOT_FOUND for nonexistent artifact', async () => {
		try {
			await call(artifactInfoProcedure, { artifactId: uuid() }, { context: makeContext(null) })
			expect.unreachable('Expected NOT_FOUND')
		} catch (error) {
			expect(error).toBeInstanceOf(ORPCError)
			expect((error as ORPCError<any, any>).code).toBe('NOT_FOUND')
		}
	})

	test('returns accessible:true to a member who can read the artifact', async () => {
		const result = await call(
			artifactInfoProcedure,
			{ artifactId },
			{ context: makeContext(createMockApiAuth({ userId: 'artifact-owner' })) },
		)

		expect(result).toEqual({ exists: true, accessible: true })
	})

	test('hides an artifact from a member who cannot read it, as if it did not exist', async () => {
		await expect(
			call(
				artifactInfoProcedure,
				{ artifactId },
				{ context: makeContext(createMockApiAuth({ userId: 'another-member' })) },
			),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
	})

	test('hides an existing artifact from an anonymous caller', async () => {
		try {
			await call(artifactInfoProcedure, { artifactId }, { context: makeContext(null) })
			expect.unreachable('Expected NOT_FOUND')
		} catch (error) {
			expect(error).toBeInstanceOf(ORPCError)
			expect((error as ORPCError<any, any>).code).toBe('NOT_FOUND')
		}
	})
})
