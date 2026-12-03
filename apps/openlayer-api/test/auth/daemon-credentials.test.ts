import { randomUUID } from 'node:crypto'

import { mintCredential, seedIdentity } from '@openlayer/identity/testing'
import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
} from '@openlayer/test-fixtures/external-test-services'
import { Effect } from 'effect'
import { generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb, type TestDb } from '../utils/test-db'

await requireExternalTestServices()

type AppFetch = (request: Request) => Response | Promise<Response>

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

describe('daemon and launch credentials through the API', () => {
	let testDb: TestDb | undefined
	let fetchApp: AppFetch | undefined
	let adminId = ''
	let memberId = ''

	const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
		if (!fetchApp) throw new Error('app not initialized')
		const response = await fetchApp(
			new Request(`http://daemon-credentials.test/rpc/${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(body),
			}),
		)
		return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> }
	}

	const headersOf = async (kind: 'session' | 'personal_access_token', userId: string) => {
		if (!testDb) throw new Error('database not initialized')
		return (await run(mintCredential(testDb.db, { kind, userId }))).headers
	}

	/** A daemon-plane request; only the daemon credential decides whether it is authenticated. */
	const daemonRequest = (daemonToken: string) =>
		post('daemon/v1/settings/get', {}, { 'x-daemon-authorization': daemonToken })

	const mintDaemonToken = async (userId: string, hostId: string) =>
		post('api/v1/auth/daemon/token/create', { hostId }, await headersOf('session', userId))

	beforeAll(async () => {
		testDb = await createTestDb('daemon_credentials')
		const databaseUrl = formatPostgresDatabaseUrl(getExternalTestServicesConfig(), testDb.databaseName)
		process.env.DATABASE_URL = databaseUrl
		process.env.DURABLE_STREAMS_ORIGIN ??= 'http://durable-streams.daemon-credentials.test'
		process.env.APP_ORIGIN ??= 'https://app.daemon-credentials.test'

		const seeded = await run(
			seedIdentity(testDb.db, {
				users: [{}, {}],
				memberships: [
					{ user: 0, role: 'admin' },
					{ user: 1, role: 'member' },
				],
			}),
		)
		;[adminId = '', memberId = ''] = seeded.userIds

		const { app } = await import('../../src/app')
		fetchApp = (request) => app.fetch(request)
	}, 60_000)

	afterAll(async () => {
		const { appRuntime } = await import('../../src/effects/app-runtime')
		await appRuntime.dispose()
		await testDb?.cleanup()
	}, 30_000)

	it('binds a host to the first member who runs a daemon on it', async () => {
		// Given a member who registered a daemon on a host
		const hostId = randomUUID()
		const first = await mintDaemonToken(memberId, hostId)
		expect(first.status).toBe(200)
		expect(first.body.token).toMatch(/^olh_/)
		expect((await daemonRequest(String(first.body.token))).status).toBe(200)

		// When another member asks for a daemon credential on the same host
		// Then it is forbidden, while the owner can mint another one
		expect((await mintDaemonToken(adminId, hostId)).status).toBe(403)
		expect((await mintDaemonToken(memberId, hostId)).status).toBe(200)
	})

	it('exchanges a launch token for a daemon credential once', async () => {
		// Given a launch token a member generated
		const launch = await post('api/v1/auth/daemon/launchToken/create', {}, await headersOf('session', memberId))
		expect(launch.status).toBe(200)
		expect(launch.body.token).toMatch(/^oll_/)
		const launchToken = String(launch.body.token)

		// When a host exchanges it, and the same token is presented again
		const exchanged = await post('api/v1/auth/daemon/token/exchange', { launchToken, hostId: randomUUID() })
		const replayed = await post('api/v1/auth/daemon/token/exchange', { launchToken, hostId: randomUUID() })

		// Then the first exchange yields a working daemon credential and the second is unauthorized
		expect(exchanged.status).toBe(200)
		expect((await daemonRequest(String(exchanged.body.token))).status).toBe(200)
		expect(replayed.status).toBe(401)
	})

	it("makes a revoked host's daemon unauthorized on its next request", async () => {
		// Given a member's daemon that is working on a host
		const hostId = randomUUID()
		const daemon = await mintDaemonToken(memberId, hostId)
		const daemonToken = String(daemon.body.token)
		expect((await daemonRequest(daemonToken)).status).toBe(200)

		// When the member revokes that host
		const revoked = await post('api/v1/auth/daemon/hosts/revoke', { hostId }, await headersOf('session', memberId))

		// Then the revocation reports the credential and the daemon's next request is unauthorized
		expect(revoked).toEqual({ status: 200, body: { revokedCredentialCount: 1 } })
		expect((await daemonRequest(daemonToken)).status).toBe(401)
	})

	it("cannot revoke another member's daemon", async () => {
		// Given a member's daemon on a host
		const hostId = randomUUID()
		const daemonToken = String((await mintDaemonToken(memberId, hostId)).body.token)

		// When an admin revokes that host
		const revoked = await post('api/v1/auth/daemon/hosts/revoke', { hostId }, await headersOf('session', adminId))

		// Then nothing is revoked and the daemon keeps working
		expect(revoked).toEqual({ status: 200, body: { revokedCredentialCount: 0 } })
		expect((await daemonRequest(daemonToken)).status).toBe(200)
	})

	it('refuses a personal access token that asks for another personal access token', async () => {
		const input = { name: 'chained', expiresInDays: 7 }
		const fromToken = await post(
			'api/v1/auth/user/personalAccessTokens/create',
			input,
			await headersOf('personal_access_token', memberId),
		)
		const fromSession = await post(
			'api/v1/auth/user/personalAccessTokens/create',
			input,
			await headersOf('session', memberId),
		)

		expect(fromToken.status).toBe(403)
		expect(fromSession.status).toBe(200)
		expect(fromSession.body.value).toMatch(/^olp_/)
	})

	it('no longer accepts a signed daemon JWT on the daemon plane', async () => {
		// Given a daemon JWT of the retired key-pair format, signed by any key
		const keys = await generateKeyPair('RS256')
		const jwt = await new SignJWT({ userId: memberId, hostId: randomUUID(), createdAt: Date.now() })
			.setProtectedHeader({ alg: 'RS256' })
			.sign(keys.privateKey)

		// Then the daemon plane answers unauthorized
		expect((await daemonRequest(jwt)).status).toBe(401)
	})
})
