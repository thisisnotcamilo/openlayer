import { credentials } from '@openlayer/db/tables/credentials'
import { eq, sql } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { edgeRequestFromHeaders, makeAuthenticator } from '../src/authenticate'
import { type IdentityService, makeIdentity, type OrganizationPrincipal } from '../src/index'
import { FakeIdentityProvider, mintCredential, seedIdentity } from '../src/testing'
import { createIdentityTestDatabase, type IdentityTestDatabase } from './test-database'

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let database: IdentityTestDatabase
let otherPool: PostgresJsDatabase
let lockPool: PostgresJsDatabase

beforeAll(async () => {
	database = await createIdentityTestDatabase()
	otherPool = database.connect()
	lockPool = database.connect()
	await run(seedIdentity(database.db, { users: [{}], memberships: [{ user: 0, role: 'admin' }] }))
}, 60_000)

afterAll(() => database?.cleanup())

const identityOn = (db: PostgresJsDatabase): IdentityService =>
	makeIdentity({ db, identityProvider: new FakeIdentityProvider() })

const daemonPrincipalOf = (token: string) =>
	run(
		makeAuthenticator(database.db).authenticate(
			'apiDaemon',
			edgeRequestFromHeaders(new Headers({ 'x-daemon-authorization': token }), new Set()),
		),
	)

let people = 0

/** A member with a signed-in session, as the API resolves it. */
async function signedInMember(): Promise<OrganizationPrincipal & { via: 'session' }> {
	people += 1
	const { userIds } = await run(
		seedIdentity(database.db, {
			users: [{ email: `racer-${people}@races.test` }],
			memberships: [{ user: 0, role: 'member' }],
		}),
	)
	const userId = userIds[0]!
	const session = await run(mintCredential(database.db, { kind: 'session', userId }))
	return {
		kind: 'user',
		via: 'session',
		credentialId: session.credentialId,
		userId,
		role: 'member',
	}
}

type MintPath = 'session' | 'launch token'

/** Starts a daemon mint for the member through either path; the launch token is minted first. */
async function startDaemonMint(
	identity: IdentityService,
	member: OrganizationPrincipal,
	hostId: string,
	path: MintPath,
) {
	if (path === 'session') return () => run(identity.credentials.issue({ kind: 'daemon', mintedBy: member, hostId }))
	const launch = await run(identityOn(database.db).credentials.issue({ kind: 'launch', mintedBy: member }))
	if (typeof launch === 'string') throw new Error(`launch token refused: ${launch}`)
	return () => run(identity.credentials.issue({ kind: 'daemon_from_launch', launchToken: launch.token, hostId }))
}

/** Holds the per-host mint lock on a third connection, so a mint for that host pauses after its checks. */
function holdHostMintLock(hostId: string) {
	let release = () => {}
	const released = new Promise<void>((resolve) => {
		release = resolve
	})
	let held = () => {}
	const acquired = new Promise<void>((resolve) => {
		held = resolve
	})
	const transaction = lockPool.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`host:${hostId}`}, 0))`)
		held()
		await released
	})
	return { acquired, release: async () => (release(), await transaction) }
}

/** Runs the revocation while the mint is paused on the host lock, then lets the mint finish. */
async function mintDuringRevocation(
	path: MintPath,
	hostId: string,
	revoke: (member: OrganizationPrincipal) => Promise<unknown>,
) {
	const member = await signedInMember()
	const hostLock = holdHostMintLock(hostId)
	await hostLock.acquired
	const mint = (await startDaemonMint(identityOn(database.db), member, hostId, path))()
	await pause(200)
	const revocation = revoke(member)
	await pause(200)
	await hostLock.release()
	const [issued] = await Promise.all([mint, revocation])
	return { member, issued }
}

const revokedAtOf = async (credentialId: string) =>
	(
		await database.db
			.select({ revokedAt: credentials.revoked_at })
			.from(credentials)
			.where(eq(credentials.id, credentialId))
	)[0]?.revokedAt ?? null

describe('a daemon credential minted while its minter or membership ends', () => {
	it('never survives a sign-out it races with, over 300 trials on two connection pools', async () => {
		// Given 300 signed-in members
		// When each mints a daemon credential and signs out at the same moment, on separate pools
		const outcomes: string[] = []
		for (let trial = 0; trial < 300; trial += 1) {
			const member = await signedInMember()
			const mint = await startDaemonMint(identityOn(database.db), member, `natural-host-${trial}`, 'session')
			const [issued] = await Promise.all([
				mint(),
				run(
					identityOn(otherPool).sessions.end({
						userId: member.userId,
						sessionId: member.credentialId,
						postLogoutRedirectUri: null,
					}),
				),
			])
			outcomes.push(
				typeof issued === 'string'
					? 'refused'
					: (await daemonPrincipalOf(issued.token))
						? 'survived'
						: 'revoked',
			)
		}

		// Then no daemon credential still authenticates after its session signed out
		const count = (outcome: string) => outcomes.filter((value) => value === outcome).length
		console.log(
			`natural race: 300 trials, ${count('revoked')} minted then revoked, ${count('refused')} refused, ${count('survived')} survived`,
		)
		expect(count('survived')).toBe(0)
	}, 120_000)

	for (const path of ['session', 'launch token'] as const) {
		it(`is revoked when its session signs out during the mint (${path})`, async () => {
			// Given a mint paused after its checks
			// When the minting session signs out meanwhile
			const { issued } = await mintDuringRevocation(path, `sign-out-${path}`, (member) =>
				run(
					identityOn(otherPool).sessions.end({
						userId: member.userId,
						sessionId: member.credentialId,
						postLogoutRedirectUri: null,
					}),
				),
			)

			// Then the credential was revoked and no longer authenticates
			if (typeof issued === 'string') throw new Error(`the paused mint was refused: ${issued}`)
			expect(await revokedAtOf(issued.id)).not.toBeNull()
			expect(await daemonPrincipalOf(issued.token)).toBeNull()
		})

		for (const command of ['deactivate', 'remove'] as const) {
			it(`stays revoked when the membership is restored after a ${command} during the mint (${path})`, async () => {
				// Given a mint paused after its checks
				// When an operator runs the membership command meanwhile
				const operator = { kind: 'operator', reason: 'race test' } as const
				const { member, issued } = await mintDuringRevocation(path, `${command}-${path}`, (target) =>
					run(
						identityOn(otherPool).directory.change(operator, {
							type: command,
							userId: target.userId,
						}),
					),
				)

				// And the membership comes back
				if (command === 'deactivate') {
					await run(
						identityOn(database.db).directory.change(operator, {
							type: 'reactivate',
							userId: member.userId,
						}),
					)
				} else {
					await run(
						seedIdentity(database.db, {
							memberships: [{ user: member.userId }],
						}),
					)
				}

				// Then the credential was revoked and does not authenticate again
				if (typeof issued === 'string') throw new Error(`the paused mint was refused: ${issued}`)
				expect(await revokedAtOf(issued.id)).not.toBeNull()
				expect(await daemonPrincipalOf(issued.token)).toBeNull()
			})
		}
	}
})
