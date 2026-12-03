import { randomUUID } from 'node:crypto'

import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { users } from '@openlayer/db/tables/users'
import { and, eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type Actor, makeIdentity } from '../src/index'
import { FakeIdentityProvider, seedIdentity } from '../src/testing'
import { createIdentityTestDatabase, type IdentityTestDatabase } from './test-database'

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

let database: IdentityTestDatabase
let otherPool: PostgresJsDatabase

beforeAll(async () => {
	database = await createIdentityTestDatabase()
	otherPool = database.connect()
}, 60_000)

afterAll(() => database?.cleanup())

const directoryOn = (db: PostgresJsDatabase) =>
	makeIdentity({ db, identityProvider: new FakeIdentityProvider() }).directory
const operator = { kind: 'operator', reason: 'last-admin test' } as const

/** An admin as the API resolved them when the request arrived. */
const adminActor = (userId: string): Actor => ({
	kind: 'member',
	principal: { kind: 'user', via: 'session', credentialId: randomUUID(), userId, role: 'admin' },
})

/** The server is one team, so each scenario starts from a team holding only its own admins. */
async function teamWithAdmins(count: number) {
	await database.db.delete(organizationMemberships)
	const { userIds } = await run(
		seedIdentity(database.db, {
			users: Array.from({ length: count }, () => ({})),
			memberships: Array.from({ length: count }, (_, user) => ({ user, role: 'admin' as const })),
		}),
	)
	return { userIds }
}

const adminsWhoCanSignIn = () =>
	database.db
		.select({ userId: organizationMemberships.user_id })
		.from(organizationMemberships)
		.innerJoin(users, eq(users.id, organizationMemberships.user_id))
		.where(
			and(
				eq(organizationMemberships.role, 'admin'),
				eq(organizationMemberships.status, 'active'),
				eq(users.status, 'active'),
			),
		)

describe('the last-admin guard', () => {
	for (const disabledThirdAdmin of [false, true]) {
		it(`keeps an admin who can sign in when two admins remove each other${disabledThirdAdmin ? ', with a third admin disabled' : ''}`, async () => {
			// Given admins A, B and C, and A's user disabled by an operator in one case
			const { userIds } = await teamWithAdmins(3)
			const [a, b, c] = userIds as [string, string, string]
			if (disabledThirdAdmin) await run(directoryOn(database.db).disableUser({ actor: operator, userId: a }))

			// When B removes C and C removes B at the same moment, on separate connection pools
			const results = await Promise.all([
				run(
					directoryOn(database.db).change(adminActor(b), {
						type: 'remove',
						userId: c,
					}),
				),
				run(
					directoryOn(otherPool).change(adminActor(c), {
						type: 'remove',
						userId: b,
					}),
				),
			])

			// Then one removal is refused, and an admin who can sign in remains
			expect(results.filter((result) => result.ok)).toHaveLength(1)
			expect((await adminsWhoCanSignIn()).length).toBeGreaterThanOrEqual(1)
		})
	}

	it('refuses a change by an admin whose membership ended after their request was authenticated', async () => {
		// Given admins A and B and a member, and B's request authenticated while B was an admin
		const { userIds } = await teamWithAdmins(2)
		const [a, b] = userIds as [string, string]
		const { userIds: memberIds } = await run(seedIdentity(database.db, { users: [{}], memberships: [{ user: 0 }] }))
		const staleB = adminActor(b)

		// When A removes B, and then B's request removes the member
		await run(
			directoryOn(database.db).change(adminActor(a), {
				type: 'remove',
				userId: b,
			}),
		)
		const late = await run(directoryOn(database.db).change(staleB, { type: 'remove', userId: memberIds[0]! }))

		// Then B is no longer an admin, so the removal is refused
		expect(late).toEqual({ ok: false, refusal: 'not_admin' })
	})

	it('lets an admin remove another admin whose user is disabled', async () => {
		// Given admins A and B, with A's user disabled
		const { userIds } = await teamWithAdmins(2)
		const [a, b] = userIds as [string, string]
		await run(directoryOn(database.db).disableUser({ actor: operator, userId: a }))

		// When B removes A
		const result = await run(
			directoryOn(database.db).change(adminActor(b), {
				type: 'remove',
				userId: a,
			}),
		)

		// Then the removal goes through, since B still administers
		expect(result).toMatchObject({ ok: true })
		expect(await adminsWhoCanSignIn()).toEqual([{ userId: b }])
	})
})
