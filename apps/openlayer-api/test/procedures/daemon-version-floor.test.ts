import { createHash, randomUUID } from 'node:crypto'

import { credentials } from '@openlayer/db/tables/credentials'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { mintCredential, seedIdentity } from '@openlayer/identity/testing'
import { DAEMON_CLI_VERSION_FLOOR } from '@openlayer/openlayer-api-contract/daemon/version-floor'
import { DAEMON_CREDENTIAL_PREFIX } from '@openlayer/schemas/effect/daemon/credential'
import { call } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { getDaemonAuthContext } from '../../src/auth/context'
import { isHostBelowDaemonVersionFloor } from '../../src/auth/daemon-version-floor'
import { heartbeatEffectProcedure as liveHeartbeatProcedure } from '../../src/orpc/daemon/hosts/heartbeat.effect'
import { updateSessionProcedure } from '../../src/orpc/daemon/sessions/update'
import { setGithubIdentityProcedure as liveSetGithubIdentityProcedure } from '../../src/orpc/daemon/users/set-github-identity.effect'
import { createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

const belowFloor = (() => {
	const [major = 0, minor = 0, patch = 0] = DAEMON_CLI_VERSION_FLOOR.split('.').map(Number)
	if (patch > 0) return `${major}.${minor}.${patch - 1}`
	return minor > 0 ? `${major}.${minor - 1}.999` : `${major - 1}.999.999`
})()

describe('daemon version floor', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let effectRuntime: ReturnType<typeof createRuntimeWithTestPostgresLayer>
	let heartbeatProcedure: typeof liveHeartbeatProcedure
	let setGithubIdentityProcedure: typeof liveSetGithubIdentityProcedure
	const userId = 'user_daemon_version_floor'

	beforeAll(async () => {
		const testDb = await createTestDb('daemon_version_floor')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		effectRuntime = createRuntimeWithTestPostgresLayer(db)
		heartbeatProcedure = bindProcedureToRuntime(liveHeartbeatProcedure, effectRuntime)
		setGithubIdentityProcedure = bindProcedureToRuntime(liveSetGithubIdentityProcedure, effectRuntime)
		await Effect.runPromise(seedIdentity(db, { users: [{ id: userId }], memberships: [{ user: userId }] }))
	}, 30000)

	afterAll(async () => {
		await effectRuntime?.dispose()
		await cleanupTestDb?.()
	}, 30000)

	const daemonContext = (input: { hostId: string; belowVersionFloor: boolean }) => ({
		context: createMockDaemonContext({
			auth: createMockDaemonAuth({ userId, ...input }),
			services: { db },
		}),
	})

	const seedHost = async (host: {
		daemon_version: string | null
		distribution?: 'cli' | 'desktop' | null
		capabilities?: string[] | null
	}) => {
		const hostId = randomUUID()
		await db.insert(onlineHosts).values({
			host_id: hostId,
			user_id: userId,
			host_name: 'floor-host',
			distribution: 'cli',
			...host,
		})
		return hostId
	}

	/** What the API sees from a daemon presenting `daemonToken`, resolved through the credential ledger. */
	const authenticate = async (daemonToken: string) => {
		const auth = await getDaemonAuthContext(
			new Request('http://daemon-version-floor.test/rpc/daemon/v1', {
				headers: { 'x-daemon-authorization': daemonToken },
			}),
			effectRuntime,
		)
		if (!auth) throw new Error('the ledger did not resolve the daemon credential')
		return auth
	}

	/** A ledger daemon credential in the format minted before the single-team release, whose segment names an organization. */
	const mintPreviousReleaseDaemonCredential = async (hostId: string) => {
		const minted = await Effect.runPromise(mintCredential(db, { kind: 'daemon', userId, hostId }))
		const segment = Buffer.from(JSON.stringify({ userId, organizationId: randomUUID(), hostId })).toString(
			'base64url',
		)
		const token = `${DAEMON_CREDENTIAL_PREFIX}${segment}.${minted.token.split('.')[1]}`
		await db
			.update(credentials)
			.set({ secret_sha256: new Uint8Array(createHash('sha256').update(token).digest()) })
			.where(eq(credentials.id, minted.credentialId))
		return token
	}

	const lookup = (hostId: string) => effectRuntime.runPromise(isHostBelowDaemonVersionFloor({ hostId, userId }))

	describe('reading the host the caller last heartbeated as', () => {
		test('Given a CLI daemon one release below the floor, then it is below', async () => {
			expect(await lookup(await seedHost({ daemon_version: belowFloor }))).toBe(true)
		})

		test('Given a CLI daemon from before the version field, then it is below', async () => {
			expect(await lookup(await seedHost({ daemon_version: null, distribution: null }))).toBe(true)
		})

		test('Given a CLI daemon at the floor, then it is not below', async () => {
			expect(await lookup(await seedHost({ daemon_version: DAEMON_CLI_VERSION_FLOOR }))).toBe(false)
		})

		test('Given a desktop daemon, a local build, and a mirror host, then none is below', async () => {
			expect(await lookup(await seedHost({ daemon_version: '0.1.0', distribution: 'desktop' }))).toBe(false)
			expect(await lookup(await seedHost({ daemon_version: 'dev' }))).toBe(false)
			expect(
				await lookup(
					await seedHost({
						daemon_version: null,
						distribution: null,
						capabilities: ['attachedSessionsOnly', 'agent:claude-code'],
					}),
				),
			).toBe(false)
		})

		test('Given a host that has not heartbeated yet, then it is not below', async () => {
			expect(await lookup(randomUUID())).toBe(false)
		})

		test('Given the same host id under another user, then that row does not count', async () => {
			const hostId = await seedHost({ daemon_version: belowFloor })
			expect(
				await effectRuntime.runPromise(isHostBelowDaemonVersionFloor({ hostId, userId: 'someone_else' })),
			).toBe(false)
		})
	})

	describe('the daemon authorization middleware', () => {
		test('Given a daemon below the floor, when it calls a classic procedure, then it gets DAEMON_UPDATE_REQUIRED', async () => {
			const hostId = randomUUID()
			await expect(
				call(
					updateSessionProcedure,
					{ sessionId: randomUUID(), status: 'running' },
					daemonContext({ hostId, belowVersionFloor: true }),
				),
			).rejects.toMatchObject({
				code: 'DAEMON_UPDATE_REQUIRED',
				status: 426,
				data: { minimumVersion: DAEMON_CLI_VERSION_FLOOR },
			})
		})

		test('Given a daemon below the floor, when it calls an Effect procedure, then it gets DAEMON_UPDATE_REQUIRED', async () => {
			const hostId = randomUUID()
			await expect(
				call(
					setGithubIdentityProcedure,
					{ login: 'octocat', externalId: '583231' },
					daemonContext({ hostId, belowVersionFloor: true }),
				),
			).rejects.toMatchObject({
				code: 'DAEMON_UPDATE_REQUIRED',
				data: { minimumVersion: DAEMON_CLI_VERSION_FLOOR },
			})
		})

		test('Given a daemon at the floor, when it calls the same procedures, then they run', async () => {
			const hostId = randomUUID()
			await expect(
				call(
					setGithubIdentityProcedure,
					{ login: 'octocat', externalId: '583231' },
					daemonContext({ hostId, belowVersionFloor: false }),
				),
			).resolves.toEqual({ ok: true })
			// The session does not exist, so NOT_FOUND shows the call reached the handler.
			await expect(
				call(
					updateSessionProcedure,
					{ sessionId: randomUUID(), status: 'running' },
					daemonContext({ hostId, belowVersionFloor: false }),
				),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
		})

		test('Given a daemon below the floor, when it heartbeats, then the beat is recorded so the app can offer the update', async () => {
			const hostId = randomUUID()
			await expect(
				call(
					heartbeatProcedure,
					{ hostId, hostName: 'old-host', daemonVersion: belowFloor },
					daemonContext({ hostId, belowVersionFloor: true }),
				),
			).resolves.toEqual({ updateRequest: null })
			expect(await lookup(hostId)).toBe(true)
		})
	})

	describe('a daemon credential from before the single-team release', () => {
		test('Given a daemon presenting one, when it calls a procedure, then it gets DAEMON_UPDATE_REQUIRED and its heartbeat still lands', async () => {
			// Given a daemon whose CLI reports `dev`, which no version floor can place, holding an old-format credential
			const hostId = randomUUID()
			const auth = await authenticate(await mintPreviousReleaseDaemonCredential(hostId))
			const context = { context: createMockDaemonContext({ auth, services: { db } }) }

			// Then the API marks it below the floor, so a procedure asks it to update
			expect(auth).toEqual({ userId, hostId, belowVersionFloor: true })
			await expect(
				call(setGithubIdentityProcedure, { login: 'octocat', externalId: '583231' }, context),
			).rejects.toMatchObject({
				code: 'DAEMON_UPDATE_REQUIRED',
				data: { minimumVersion: DAEMON_CLI_VERSION_FLOOR },
			})

			// And the heartbeat still records the host, which stays below the floor by its credential alone
			await expect(
				call(heartbeatProcedure, { hostId, hostName: 'old-credential-host', daemonVersion: 'dev' }, context),
			).resolves.toEqual({ updateRequest: null })
			expect(await lookup(hostId)).toBe(false)
			expect((await authenticate(await mintPreviousReleaseDaemonCredential(hostId))).belowVersionFloor).toBe(true)
		})

		test('Given a daemon presenting a current credential and reporting dev, then it is not below the floor', async () => {
			const hostId = randomUUID()
			const minted = await Effect.runPromise(mintCredential(db, { kind: 'daemon', userId, hostId }))
			const auth = await authenticate(minted.token)

			expect(auth).toEqual({ userId, hostId, belowVersionFloor: false })
			await expect(
				call(
					heartbeatProcedure,
					{ hostId, hostName: 'current-credential-host', daemonVersion: 'dev' },
					{
						context: createMockDaemonContext({ auth, services: { db } }),
					},
				),
			).resolves.toEqual({ updateRequest: null })
			expect((await authenticate(minted.token)).belowVersionFloor).toBe(false)
		})
	})
})
