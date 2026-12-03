import { randomUUID } from 'node:crypto'

import { userIdentities } from '@openlayer/db/tables/user-identities'
import { call } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { setGithubIdentityProcedure as liveSetGithubIdentityProcedure } from '../../src/orpc/daemon/users/set-github-identity.effect'
import { createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('daemon/users/set-github-identity', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let effectRuntime: ReturnType<typeof createRuntimeWithTestPostgresLayer> | undefined
	let setGithubIdentityProcedure: typeof liveSetGithubIdentityProcedure
	const userId = 'user_daemon_github_identity'
	const hostId = randomUUID()

	beforeAll(async () => {
		const testDb = await createTestDb('daemon_set_github_identity')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		effectRuntime = createRuntimeWithTestPostgresLayer(db)
		setGithubIdentityProcedure = bindProcedureToRuntime(liveSetGithubIdentityProcedure, effectRuntime)
	}, 30000)

	afterAll(async () => {
		await effectRuntime?.dispose()
		await cleanupTestDb?.()
	}, 30000)

	const createDaemonContext = () => ({
		context: createMockDaemonContext({
			auth: createMockDaemonAuth({ userId, hostId }),
			services: { db },
		}),
	})

	test('set-github-identity upserts and a changed external_id overwrites', async () => {
		const first = await call(
			setGithubIdentityProcedure,
			{ login: 'octocat', externalId: '583231', email: 'octo@example.com' },
			createDaemonContext(),
		)
		expect(first).toEqual({ ok: true })

		const rowsAfterFirst = await db
			.select()
			.from(userIdentities)
			.where(and(eq(userIdentities.provider, 'github'), eq(userIdentities.user_id, userId)))
		expect(rowsAfterFirst).toHaveLength(1)
		expect(rowsAfterFirst[0]).toMatchObject({
			external_id: '583231',
			external_login: 'octocat',
			source: 'daemon_gh_cli',
		})

		// Re-auth as a different GitHub account overwrites in place.
		await call(setGithubIdentityProcedure, { login: 'octocat-two', externalId: '999999' }, createDaemonContext())

		const rowsAfterSecond = await db
			.select()
			.from(userIdentities)
			.where(and(eq(userIdentities.provider, 'github'), eq(userIdentities.user_id, userId)))
		expect(rowsAfterSecond).toHaveLength(1)
		expect(rowsAfterSecond[0]).toMatchObject({ external_id: '999999', external_login: 'octocat-two' })
	})
})
