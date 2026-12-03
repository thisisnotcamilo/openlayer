import { seedIdentity } from '@openlayer/identity/testing'
import { call } from '@orpc/server'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { listActiveOrgMembersProcedure, listOrgMembersProcedure } from '../../src/orpc/api/org/members-list'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('member lists', () => {
	let db: PostgresJsDatabase
	let cleanupTestDb: (() => Promise<void>) | undefined

	beforeAll(async () => {
		const testDb = await createTestDb('members_list')
		db = testDb.db
		cleanupTestDb = testDb.cleanup
	}, 60_000)

	afterAll(async () => {
		await cleanupTestDb?.()
	}, 30_000)

	test('lists every member and filters the active list to active members', async () => {
		await Effect.runPromise(
			seedIdentity(db, {
				users: [
					{ id: 'user-active', email: 'active@example.com' },
					{ id: 'user-inactive', email: 'inactive@example.com' },
					{ id: 'user-pending', email: 'pending@example.com' },
				],
				memberships: [
					{ user: 'user-active', status: 'active' },
					{ user: 'user-inactive', status: 'inactive' },
					{ user: 'user-pending', status: 'invited' },
				],
			}),
		)

		const context = createMockApiContext({
			auth: createMockApiAuth({}),
			services: { db },
		})

		const [allResult, activeResult] = await Promise.all([
			call(listOrgMembersProcedure, {}, { context }),
			call(listActiveOrgMembersProcedure, {}, { context }),
		])

		expect(allResult.members.map((member) => member.id)).toEqual(['user-active', 'user-inactive', 'user-pending'])
		expect(activeResult.members.map((member) => member.id)).toEqual(['user-active'])
	})
})
