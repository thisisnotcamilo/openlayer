import { createHash, randomUUID } from 'node:crypto'

import { credentials as credentialsTable } from '@openlayer/db/tables/credentials'
import type { IdentityDatabase } from '@openlayer/identity/authenticate'
import { mintCredential, seedIdentity } from '@openlayer/identity/testing'
import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
} from '@openlayer/test-fixtures/external-test-services'
import { eq } from 'drizzle-orm'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { Effect } from 'effect'
import { Hono } from 'hono'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { AppConfig, SimpleAuthContext } from '../src/app-config'
import { createAuthMiddleware } from '../src/middleware'
import { type AppRuntime, createTestAppRuntime } from '../src/testing'
import { requireExternalTestServices } from './utils/external-test-services'
import { migrationsFolder } from './utils/postgres'

await requireExternalTestServices()

const ALLOWED_ORIGIN = 'https://app.proxy.test'
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

let admin: postgres.Sql
let client: postgres.Sql
let databaseName: string
let db: PostgresJsDatabase
let runtime: AppRuntime
let memberId: string
let credentials: Record<
	'session' | 'webSession' | 'sessionOfNonMember' | 'daemon' | 'personalAccessToken',
	{ token: string; headers: Record<string, string> }
>

beforeAll(async () => {
	const config = getExternalTestServicesConfig()
	databaseName = `proxy_identity_${randomUUID().replaceAll('-', '').slice(0, 12)}`
	admin = postgres(config.postgresAdminUrl, { max: 1, onnotice: () => {} })
	await admin.unsafe(`CREATE DATABASE "${databaseName}"`)
	client = postgres(formatPostgresDatabaseUrl(config, databaseName), { max: 5, onnotice: () => {} })
	db = drizzle(client)
	await db.execute('CREATE SCHEMA IF NOT EXISTS "drizzle"')
	await migrate(db, { migrationsFolder })

	const seeded = await run(
		seedIdentity(db, {
			users: [{}, {}],
			memberships: [{ user: 0 }],
		}),
	)
	memberId = seeded.userIds[0]!
	const outsiderId = seeded.userIds[1]!
	credentials = {
		session: await run(mintCredential(db, { kind: 'session', userId: memberId })),
		webSession: await run(mintCredential(db, { kind: 'session', userId: memberId, client: 'web' })),
		sessionOfNonMember: await run(mintCredential(db, { kind: 'session', userId: outsiderId })),
		daemon: await run(mintCredential(db, { kind: 'daemon', userId: memberId, hostId: 'host-proxy' })),
		personalAccessToken: await run(mintCredential(db, { kind: 'personal_access_token', userId: memberId })),
	}
	runtime = createTestAppRuntime({
		electricShapeUrl: 'http://electric.proxy.test/v1/shape',
		durableStreamsOrigin: 'http://streams.proxy.test',
	})
}, 60_000)

afterAll(async () => {
	await runtime?.dispose()
	await client?.end({ timeout: 5 })
	await admin?.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
	await admin?.end({ timeout: 5 })
}, 30_000)

function proxyWith(database: IdentityDatabase) {
	const app = new Hono<{ Variables: { authContext: SimpleAuthContext } }>()
	const config = {
		electricShapeUrl: 'http://electric.proxy.test/v1/shape',
		durableStreamsOrigin: 'http://streams.proxy.test',
		effectRuntime: runtime,
		db: database,
		allowedOrigins: new Set([ALLOWED_ORIGIN]),
	} as AppConfig
	app.use(createAuthMiddleware(config))
	app.get('/whoami', (c) => c.json(c.var.authContext))
	return app
}

describe('proxy authentication of identity credentials', () => {
	it('accepts a member session and a daemon credential with its host', async () => {
		const app = proxyWith(db)

		const session = await app.request('/whoami', { headers: credentials.session.headers })
		const daemon = await app.request('/whoami', { headers: credentials.daemon.headers })

		expect(session.status).toBe(200)
		expect(await session.json()).toEqual({ userId: memberId })
		expect(daemon.status).toBe(200)
		expect(await daemon.json()).toEqual({ userId: memberId, hostId: 'host-proxy' })
	})

	it('rejects a personal access token and a session of a person who is not a member', async () => {
		const app = proxyWith(db)

		const token = await app.request('/whoami', { headers: credentials.personalAccessToken.headers })
		const nonMember = await app.request('/whoami', { headers: credentials.sessionOfNonMember.headers })

		expect(token.status).toBe(401)
		expect(nonMember.status).toBe(401)
	})

	it('reads the session cookie only on a request from an allowed origin', async () => {
		const app = proxyWith(db)
		const cookie = `openlayer_session=${credentials.webSession.token}`

		const allowed = await app.request('/whoami', { headers: { cookie, origin: ALLOWED_ORIGIN } })
		const foreign = await app.request('/whoami', { headers: { cookie, origin: 'https://evil.proxy.test' } })
		const originless = await app.request('/whoami', { headers: { cookie } })

		expect(allowed.status).toBe(200)
		expect(await allowed.json()).toEqual({ userId: memberId })
		expect(foreign.status).toBe(401)
		expect(originless.status).toBe(401)
	})

	it('never accepts an identity provider token as a bearer', async () => {
		// Given an ID-token-shaped JWT and an opaque access token from the identity provider
		// When either is sent as a bearer
		// Then the proxy answers 401, because neither is a ledger credential
		const app = proxyWith(db)
		const idToken = // gitleaks:allow
			'eyJhbGciOiJSUzI1NiIsImtpZCI6IjEifQ.eyJpc3MiOiJodHRwczovL2F1dGgucHJveHkudGVzdCIsImF1ZCI6IndlYiJ9.c2lnbmF0dXJl' // gitleaks:allow

		for (const token of [idToken, 'V1StGXR8_Z5jdHi6B-myT_opaque_access_token']) {
			const response = await app.request('/whoami', { headers: { authorization: `Bearer ${token}` } })
			expect(response.status).toBe(401)
		}
	})

	it('answers 401 to a daemon JWT of the retired key-pair format', async () => {
		// Given a daemon JWT as the API used to sign it, with a valid-looking identity
		const claims = Buffer.from(JSON.stringify({ userId: memberId, hostId: 'host-proxy', createdAt: 1 })).toString(
			'base64url',
		)
		const jwt = `eyJhbGciOiJSUzI1NiJ9.${claims}.c2lnbmF0dXJl`

		// When a daemon presents it
		const response = await proxyWith(db).request('/whoami', { headers: { 'x-daemon-authorization': jwt } })

		// Then the proxy answers 401, because daemons present only ledger credentials
		expect(response.status).toBe(401)
	})

	it('answers DAEMON_UPDATE_REQUIRED to a daemon credential minted before the single-team release', async () => {
		// Given a ledger daemon credential whose identity segment still names an organization
		const minted = await run(mintCredential(db, { kind: 'daemon', userId: memberId, hostId: 'host-old' }))
		const segment = Buffer.from(
			JSON.stringify({ userId: memberId, organizationId: randomUUID(), hostId: 'host-old' }),
		).toString('base64url')
		const token = `olh_${segment}.${minted.token.split('.')[1]}`
		await db
			.update(credentialsTable)
			.set({ secret_sha256: new Uint8Array(createHash('sha256').update(token).digest()) })
			.where(eq(credentialsTable.id, minted.credentialId))

		// When its daemon syncs through the proxy
		const response = await proxyWith(db).request('/whoami', { headers: { 'x-daemon-authorization': token } })

		// Then the proxy refuses it with the API's update-your-host answer, not a 401 the daemon would retry
		expect(response.status).toBe(426)
		expect(await response.json()).toMatchObject({
			code: 'DAEMON_UPDATE_REQUIRED',
			data: { minimumVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/) },
		})
	})

	it('does not swallow a rejected next() as an auth_failure 401; it lets the error propagate', async () => {
		// In production the downstream error is a Response-finalization throw that surfaces as a
		// rejection of the auth middleware's `next()`. We reproduce that condition directly here
		// (Hono's compose would otherwise route a handler throw to onError, never to this middleware).
		const middleware = createAuthMiddleware({
			electricShapeUrl: 'http://electric.proxy.test/v1/shape',
			durableStreamsOrigin: 'http://streams.proxy.test',
			effectRuntime: runtime,
			db,
		} as AppConfig)
		const ctx = {
			req: { raw: new Request('http://proxy.test/', { headers: credentials.daemon.headers }) },
			set: () => {},
			newResponse: (body: string | null, status: number) => new Response(body, { status }),
		}
		const next = () => Promise.reject(new Error('downstream finalization error'))

		await expect((middleware as (c: unknown, n: unknown) => Promise<unknown>)(ctx, next)).rejects.toThrow(
			'downstream finalization error',
		)
	})

	it('answers 503 when the credential ledger cannot be read', async () => {
		const unreachable = new Proxy({} as IdentityDatabase, {
			get: () => {
				throw new Error('database unavailable')
			},
		})

		const response = await proxyWith(unreachable).request('/whoami', { headers: credentials.session.headers })

		expect(response.status).toBe(503)
	})
})
