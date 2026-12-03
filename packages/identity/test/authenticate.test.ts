import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
	allowedOriginsFromEnvironment,
	edgeRequestFromHeaders,
	type IdentityDatabase,
	makeAuthenticator,
} from '../src/authenticate'
import { mintCredential, seedIdentity } from '../src/testing'
import { createIdentityTestDatabase, type IdentityTestDatabase } from './test-database'

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
const ALLOWED = new Set(['https://app.test'])

let database: IdentityTestDatabase
let sessionToken: string

beforeAll(async () => {
	database = await createIdentityTestDatabase()
	const { userIds } = await run(seedIdentity(database.db, { users: [{}], memberships: [{ user: 0 }] }))
	sessionToken = (await run(mintCredential(database.db, { kind: 'session', userId: userIds[0]!, client: 'web' })))
		.token
}, 60_000)

afterAll(() => database?.cleanup())

/** A database that fails the test if anything queries it. */
const untouchable = new Proxy({} as IdentityDatabase, {
	get: () => {
		throw new Error('the database was queried')
	},
})

describe('authenticator', () => {
	it.each([
		[
			'an identity provider ID token', // gitleaks:allow
			'eyJhbGciOiJSUzI1NiIsImtpZCI6IjEifQ.eyJpc3MiOiJodHRwczovL2lkcCIsImF1ZCI6ImFwcCJ9.c2lnbmF0dXJl', // gitleaks:allow
		],
		['an identity provider access token', 'V1StGXR8_Z5jdHi6B-myT_opaque_access_token'],
		['a vendor API key', 'sk_live_a1b2c3'], // gitleaks:allow
	])('rejects %s on every edge without a database query', async (_scenario, token) => {
		const authenticator = makeAuthenticator(untouchable)
		const request = edgeRequestFromHeaders(
			new Headers({ authorization: `Bearer ${token}`, 'x-daemon-authorization': token }),
			ALLOWED,
		)
		for (const edge of ['apiUser', 'apiDaemon', 'proxy'] as const) {
			expect(await run(authenticator.authenticate(edge, request))).toBeNull()
		}
	})

	it('reads the session cookie only on a request from an allowed origin', async () => {
		const authenticator = makeAuthenticator(database.db)
		const cookie = `theme=dark; openlayer_session=${sessionToken}`
		const fromOrigin = (origin: string | null) => {
			const headers = new Headers({ cookie })
			if (origin) headers.set('origin', origin)
			return run(authenticator.authenticate('apiUser', edgeRequestFromHeaders(headers, ALLOWED)))
		}
		expect(await fromOrigin('https://app.test')).toMatchObject({ via: 'session' })
		expect(await fromOrigin('https://evil.test')).toBeNull()
		expect(await fromOrigin(null)).toBeNull()
	})

	it('allows the web and extra configured origins exactly as the Origin header spells them', () => {
		// Given the web origin with a trailing slash and extra origins with stray spaces, an empty entry, and a duplicate
		// When the allowlist is read from that environment
		// Then each origin is listed once in its Origin-header form, and nothing else is
		const origins = allowedOriginsFromEnvironment({
			APP_ORIGIN: 'https://app.test/',
			OPENLAYER_ALLOWED_ORIGINS: ' tauri://localhost , ,https://app.test',
		})
		expect([...origins]).toEqual(['https://app.test', 'tauri://localhost'])
		expect(allowedOriginsFromEnvironment({}).size).toBe(0)
	})

	it('prefers the bearer over the cookie', async () => {
		const request = edgeRequestFromHeaders(
			new Headers({
				authorization: 'Bearer ols_unknown',
				cookie: `openlayer_session=${sessionToken}`,
				origin: 'https://app.test',
			}),
			ALLOWED,
		)
		expect(await run(makeAuthenticator(database.db).authenticate('apiUser', request))).toBeNull()
	})
})
