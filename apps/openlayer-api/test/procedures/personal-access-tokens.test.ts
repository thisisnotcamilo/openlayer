import { edgeRequestFromHeaders, makeAuthenticator } from '@openlayer/identity/authenticate'
import { mintCredential, seedIdentity } from '@openlayer/identity/testing'
import { call } from '@orpc/server'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import type { AuthContext } from '../../src/auth/context'
import { createPersonalAccessTokenProcedure as liveCreateProcedure } from '../../src/orpc/api/auth/user/personal-access-tokens-create.effect'
import { listPersonalAccessTokensProcedure as liveListProcedure } from '../../src/orpc/api/auth/user/personal-access-tokens-list.effect'
import { revokePersonalAccessTokenProcedure as liveRevokeProcedure } from '../../src/orpc/api/auth/user/personal-access-tokens-revoke.effect'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

describe('personal access token procedures', () => {
	let cleanup: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let runtime: ReturnType<typeof createRuntimeWithTestPostgresLayer> | undefined
	let userId = ''

	beforeAll(async () => {
		const testDb = await createTestDb('pat_procedures')
		cleanup = testDb.cleanup
		db = testDb.db
		const seeded = await run(
			seedIdentity(db, {
				users: [{}],
				memberships: [{ user: 0 }],
			}),
		)
		userId = seeded.userIds[0] ?? ''
		runtime = createRuntimeWithTestPostgresLayer(db)
	}, 60_000)

	afterAll(async () => {
		await runtime?.dispose()
		await cleanup?.()
	}, 30_000)

	/** The context of a request authenticated by a freshly minted session or personal access token. */
	async function context(via: 'session' | 'personal_access_token' = 'session') {
		const credential = await run(mintCredential(db, { kind: via, userId }))
		const auth: AuthContext = createMockApiAuth({
			userId,
			via,
			credentialId: credential.credentialId,
		})
		return { context: createMockApiContext({ auth }) }
	}

	const procedures = () => {
		if (!runtime) throw new Error('Test runtime was not initialized')
		return {
			create: bindProcedureToRuntime(liveCreateProcedure, runtime),
			list: bindProcedureToRuntime(liveListProcedure, runtime),
			revoke: bindProcedureToRuntime(liveRevokeProcedure, runtime),
		}
	}

	test('creates a one-time value and lists metadata without the raw secret', async () => {
		const { create, list } = procedures()

		const created = await call(create, { name: 'Actions', expiresInDays: 7 }, await context())
		expect(created).toMatchObject({ token: { name: 'Actions' }, value: expect.stringMatching(/^olp_/) })

		const listed = await call(list, {}, await context())
		expect(listed.tokens).toEqual([expect.objectContaining({ id: created.token.id })])
		expect(listed.tokens[0]).not.toHaveProperty('value')
	})

	test('permanently revokes an owned key and maps an unknown key to NOT_FOUND', async () => {
		const { create, list, revoke } = procedures()
		const created = await call(create, { name: 'Revoked', expiresInDays: 7 }, await context())

		await expect(call(revoke, { id: created.token.id }, await context())).resolves.toEqual({ success: true })
		expect((await call(list, {}, await context())).tokens.map((token) => token.id)).not.toContain(created.token.id)
		const authenticated = await run(
			makeAuthenticator(db).authenticate(
				'apiUser',
				edgeRequestFromHeaders(new Headers({ authorization: `Bearer ${created.value}` }), new Set()),
			),
		)
		expect(authenticated).toBeNull()
		await expect(call(revoke, { id: 'unknown' }, await context())).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
	})

	test('refuses to create a personal access token from a personal access token', async () => {
		// Given a request authenticated by a personal access token
		// When it asks for another personal access token
		// Then it is forbidden and no token is created
		const { create, list } = procedures()
		const tokenContext = await context('personal_access_token')
		const before = (await call(list, {}, await context())).tokens.length

		await expect(call(create, { name: 'Chained', expiresInDays: 7 }, tokenContext)).rejects.toMatchObject({
			code: 'FORBIDDEN',
		})
		expect((await call(list, {}, await context())).tokens).toHaveLength(before)
	})
})
