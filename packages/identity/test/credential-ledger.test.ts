import { credentials } from '@openlayer/db/tables/credentials'
import { eq } from 'drizzle-orm'
import { Clock, Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { edgeRequestFromHeaders, type Edge, makeAuthenticator } from '../src/authenticate'
import { makeIdentity, type OrganizationPrincipal, type SessionPrincipal } from '../src/index'
import { DAEMON_POLICY, DAY, LAUNCH_POLICY, SESSION_POLICY, TOUCH_INTERVAL_MS } from '../src/policy'
import { FakeIdentityProvider, mintCredential, seedIdentity } from '../src/testing'
import { createIdentityTestDatabase, type IdentityTestDatabase } from './test-database'

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

let database: IdentityTestDatabase
let adminId: string
let memberId: string
let otherMemberId: string

beforeAll(async () => {
	database = await createIdentityTestDatabase()
	const seeded = await run(
		seedIdentity(database.db, {
			users: [{ firstName: 'Ada' }, { firstName: 'Bea' }, { firstName: 'Cy' }],
			memberships: [
				{ user: 0, role: 'admin' },
				{ user: 1, role: 'admin' },
				{ user: 2, role: 'member' },
			],
		}),
	)
	;[adminId, memberId, otherMemberId] = seeded.userIds as [string, string, string]
}, 60_000)

afterAll(() => database?.cleanup())

const authenticate = <E extends Edge>(edge: E, headers: Record<string, string>) =>
	run(makeAuthenticator(database.db).authenticate(edge, edgeRequestFromHeaders(new Headers(headers), new Set())))

const identity = () => makeIdentity({ db: database.db, identityProvider: new FakeIdentityProvider() })

const sessionPrincipal = async (userId: string): Promise<OrganizationPrincipal & { via: 'session' }> => {
	const session = await run(mintCredential(database.db, { kind: 'session', userId }))
	const principal = await authenticate('apiUser', session.headers)
	if (principal == null || principal.via !== 'session') throw new Error('expected a session principal')
	return { ...principal, via: 'session' }
}

describe('credential ledger', () => {
	it('reads the role from the membership on every request, so a demotion applies to the next one', async () => {
		// Given an admin session
		const session = await run(mintCredential(database.db, { kind: 'session', userId: memberId }))
		expect(await authenticate('apiUser', session.headers)).toMatchObject({ role: 'admin' })
		// When another admin demotes that user
		const admin = await sessionPrincipal(adminId)
		const changed = await run(
			identity().directory.change(
				{ kind: 'member', principal: admin },
				{
					type: 'changeRole',
					userId: memberId,
					role: 'member',
				},
			),
		)
		expect(changed.ok).toBe(true)
		// Then the same session acts as a member on its next request
		expect(await authenticate('apiUser', session.headers)).toMatchObject({ role: 'member' })
		await run(
			identity().directory.change(
				{ kind: 'member', principal: admin },
				{
					type: 'changeRole',
					userId: memberId,
					role: 'admin',
				},
			),
		)
	})

	it('accepts each credential only on the edges that take it', async () => {
		const session = await run(mintCredential(database.db, { kind: 'session', userId: otherMemberId }))
		const pat = await run(mintCredential(database.db, { kind: 'personal_access_token', userId: otherMemberId }))
		const daemon = await run(
			mintCredential(database.db, { kind: 'daemon', userId: otherMemberId, hostId: 'edge-host' }),
		)
		const daemonAsBearer = { authorization: `Bearer ${daemon.token}` }
		expect(await authenticate('apiUser', session.headers)).toMatchObject({ via: 'session' })
		expect(await authenticate('apiUser', pat.headers)).toMatchObject({
			via: 'personal_access_token',
			role: 'member',
		})
		expect(await authenticate('apiUser', daemonAsBearer)).toBeNull()
		expect(await authenticate('proxy', session.headers)).toMatchObject({ kind: 'user' })
		expect(await authenticate('proxy', pat.headers)).toBeNull()
		expect(await authenticate('proxy', daemon.headers)).toMatchObject({ kind: 'daemon', hostId: 'edge-host' })
		expect(await authenticate('apiDaemon', daemon.headers)).toEqual({
			kind: 'daemon',
			userId: otherMemberId,
			hostId: 'edge-host',
		})
		expect(await authenticate('apiDaemon', { 'x-daemon-authorization': session.token })).toBeNull()
	})

	it('revokes everything a session minted when the session ends', async () => {
		// Given a session that minted a personal access token, a launch token and a daemon credential
		const minter = await sessionPrincipal(otherMemberId)
		const ledger = identity().credentials
		const pat = await run(
			ledger.issue({ kind: 'personal_access_token', mintedBy: minter, name: 'ci', lifetimeDays: 7 }),
		)
		const launch = await run(ledger.issue({ kind: 'launch', mintedBy: minter }))
		if (typeof pat === 'string' || typeof launch === 'string') throw new Error('mint refused')
		const daemon = await run(
			ledger.issue({ kind: 'daemon_from_launch', launchToken: launch.token, hostId: 'cascade-host' }),
		)
		if (typeof daemon === 'string') throw new Error('exchange refused')
		expect(await authenticate('apiDaemon', { 'x-daemon-authorization': daemon.token })).not.toBeNull()
		// When the session ends
		await run(
			identity().sessions.end({
				userId: otherMemberId,
				sessionId: minter.credentialId,
				postLogoutRedirectUri: null,
			}),
		)
		// Then none of them authenticates any more
		expect(await authenticate('apiUser', { authorization: `Bearer ${pat.token}` })).toBeNull()
		expect(await authenticate('apiDaemon', { 'x-daemon-authorization': daemon.token })).toBeNull()
	})

	it('caps personal access tokens and launch tokens at their minter and gives daemon credentials no absolute expiry', async () => {
		const minter = await sessionPrincipal(otherMemberId)
		const [minterRow] = await database.db
			.select({ expiresAt: credentials.expires_at })
			.from(credentials)
			.where(eq(credentials.id, minter.credentialId))
		const launch = await run(identity().credentials.issue({ kind: 'launch', mintedBy: minter }))
		if (typeof launch === 'string') throw new Error('mint refused')
		expect(launch.expiresAt).toBeLessThanOrEqual(Date.now() + DAY + 1000)
		const daemon = await run(
			identity().credentials.issue({
				kind: 'daemon_from_launch',
				launchToken: launch.token,
				hostId: 'clamp-host',
			}),
		)
		if (typeof daemon === 'string') throw new Error('exchange refused')
		expect(daemon.expiresAt).toBeNull()
		const pat = await run(
			identity().credentials.issue({
				kind: 'personal_access_token',
				mintedBy: minter,
				name: 'long',
				lifetimeDays: 90,
			}),
		)
		if (typeof pat === 'string') throw new Error('mint refused')
		expect(pat.expiresAt).toBeLessThanOrEqual(minterRow!.expiresAt!)
	})

	it('consumes a launch token once, even when two exchanges race on separate connections', async () => {
		const minter = await sessionPrincipal(otherMemberId)
		const launch = await run(identity().credentials.issue({ kind: 'launch', mintedBy: minter }))
		if (typeof launch === 'string') throw new Error('mint refused')
		const exchange = (db: typeof database.db) =>
			makeIdentity({ db, identityProvider: new FakeIdentityProvider() }).credentials.issue({
				kind: 'daemon_from_launch',
				launchToken: launch.token,
				hostId: 'race-host',
			})
		const results = await Promise.all([run(exchange(database.connect())), run(exchange(database.connect()))])
		expect(results.filter((result) => typeof result === 'string')).toEqual(['launch_token_invalid_or_used'])
		expect(results.filter((result) => typeof result !== 'string')).toHaveLength(1)
	})

	it("binds a host to the first user running a daemon on it, until that user's daemon credentials end", async () => {
		const owner = await sessionPrincipal(otherMemberId)
		const intruder = await sessionPrincipal(adminId)
		const first = await run(identity().credentials.issue({ kind: 'daemon', mintedBy: owner, hostId: 'bound-host' }))
		expect(typeof first).not.toBe('string')
		expect(
			await run(identity().credentials.issue({ kind: 'daemon', mintedBy: intruder, hostId: 'bound-host' })),
		).toBe('host_owned_by_other_user')
		expect(
			typeof (await run(identity().credentials.issue({ kind: 'daemon', mintedBy: owner, hostId: 'bound-host' }))),
		).not.toBe('string')
		// The per-host revoke ends every daemon credential of the owner on that host
		const revoked = await run(
			identity().credentials.revoke({ hostId: 'bound-host', ownerUserId: otherMemberId }, 'host_revoked'),
		)
		expect(revoked).toBe(2)
		if (typeof first === 'string') throw new Error('unreachable')
		expect(await authenticate('apiDaemon', { 'x-daemon-authorization': first.token })).toBeNull()
		expect(
			typeof (await run(
				identity().credentials.issue({ kind: 'daemon', mintedBy: intruder, hostId: 'bound-host' }),
			)),
		).not.toBe('string')
	})

	it('refuses a personal access token as the minter of another personal access token', async () => {
		const pat = await run(mintCredential(database.db, { kind: 'personal_access_token', userId: otherMemberId }))
		const principal = await authenticate('apiUser', pat.headers)
		if (principal == null) throw new Error('expected a principal')
		const mint = (mintedBy: SessionPrincipal) =>
			identity().credentials.issue({ kind: 'personal_access_token', mintedBy, name: 'x', lifetimeDays: 7 })
		// @ts-expect-error The type forbids a personal access token as the minter; the runtime check backs it up.
		expect(await run(mint(principal))).toBe('minter_not_allowed')
	})

	it('slides expiry with at most one write per touch interval', async () => {
		const session = await run(
			mintCredential(database.db, { kind: 'session', userId: otherMemberId, client: 'web' }),
		)
		const read = async () =>
			(await database.db.select().from(credentials).where(eq(credentials.id, session.credentialId)))[0]!
		await authenticate('apiUser', session.headers)
		const first = await read()
		expect(first.last_used_at).not.toBeNull()
		await authenticate('apiUser', session.headers)
		expect((await read()).last_used_at).toBe(first.last_used_at)
		const stale = first.last_used_at! - TOUCH_INTERVAL_MS
		await database.db
			.update(credentials)
			.set({ last_used_at: stale })
			.where(eq(credentials.id, session.credentialId))
		await authenticate('apiUser', session.headers)
		const touched = await read()
		expect(touched.last_used_at).toBeGreaterThan(stale)
		expect(touched.idle_expires_at).toBeGreaterThanOrEqual(first.idle_expires_at!)
	})

	describe('daemon credential lifetime', () => {
		const runAtTestClock = <A, E>(effect: Effect.Effect<A, E>) =>
			Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())))
		const daemonPrincipal = (token: string) =>
			makeAuthenticator(database.db).authenticate(
				'apiDaemon',
				edgeRequestFromHeaders(new Headers({ 'x-daemon-authorization': token }), new Set()),
			)
		const seedMembers = (count: number) =>
			seedIdentity(database.db, {
				users: Array.from({ length: count }, () => ({})),
				memberships: Array.from({ length: count }, (_, user) => ({ user })),
			})
		const operator = { kind: 'operator', reason: 'daemon lifetime test' } as const
		// One use per window keeps a daemon alive; this many windows outlast the 90-day session cap.
		const usedWindows = Math.ceil(SESSION_POLICY.cli.absoluteMs / (DAEMON_POLICY.idleMs - DAY)) + 1

		it("outlives the minting session's absolute expiry while used, and ends with the membership or the user", () =>
			runAtTestClock(
				Effect.gen(function* () {
					// Given two members who each run a daemon minted from a CLI session, and an unused daemon
					yield* TestClock.setTime(Date.UTC(2026, 0, 1))
					const { userIds } = yield* seedMembers(2)
					const [deactivatedId = '', disabledId = ''] = userIds
					const daemonOf = (userId: string, hostId: string) =>
						mintCredential(database.db, { kind: 'daemon', userId, hostId })
					const deactivated = yield* daemonOf(deactivatedId, 'lifetime-deactivated-host')
					const disabled = yield* daemonOf(disabledId, 'lifetime-disabled-host')
					const unused = yield* daemonOf(disabledId, 'lifetime-unused-host')
					const [minter] = yield* Effect.promise(() =>
						database.db
							.select({ mintedBy: credentials.minted_by_credential_id })
							.from(credentials)
							.where(eq(credentials.id, deactivated.credentialId)),
					)
					const [session] = yield* Effect.promise(() =>
						database.db
							.select({ expiresAt: credentials.expires_at })
							.from(credentials)
							.where(eq(credentials.id, minter?.mintedBy ?? '')),
					)

					// When both daemons make a request once per idle window until well past that session's expiry
					for (let window = 0; window < usedWindows; window++) {
						yield* TestClock.adjust(DAEMON_POLICY.idleMs - DAY)
						expect(yield* daemonPrincipal(deactivated.token)).not.toBeNull()
						expect(yield* daemonPrincipal(disabled.token)).not.toBeNull()
					}

					// Then both still authenticate after the session has expired, and the unused daemon has idled out
					expect(yield* Clock.currentTimeMillis).toBeGreaterThan(session?.expiresAt ?? Infinity)
					expect(yield* daemonPrincipal(unused.token)).toBeNull()

					// When an operator deactivates the first member's membership
					const change = yield* identity().directory.change(operator, {
						type: 'deactivate',
						userId: deactivatedId,
					})
					expect(change.ok).toBe(true)

					// Then that daemon stops on its next request and the other daemon keeps working
					expect(yield* daemonPrincipal(deactivated.token)).toBeNull()
					expect(yield* daemonPrincipal(disabled.token)).not.toBeNull()

					// When the second user is disabled
					yield* identity().directory.disableUser({ actor: operator, userId: disabledId })

					// Then the second daemon stops on its next request too
					expect(yield* daemonPrincipal(disabled.token)).toBeNull()
				}),
			))

		it("outlives the launch token's redeem window and the launch token's minter", () =>
			runAtTestClock(
				Effect.gen(function* () {
					// Given a daemon credential exchanged from a launch token that a CLI session minted
					yield* TestClock.setTime(Date.UTC(2026, 0, 1))
					const { userIds } = yield* seedMembers(1)
					const launch = yield* mintCredential(database.db, { kind: 'launch', userId: userIds[0] ?? '' })
					const daemon = yield* identity().credentials.issue({
						kind: 'daemon_from_launch',
						launchToken: launch.token,
						hostId: 'lifetime-launch-host',
					})
					if (typeof daemon === 'string') return yield* Effect.die(new Error(`exchange refused: ${daemon}`))
					expect(daemon.expiresAt).toBeNull()

					// When it makes a request just after the redeem window and then once per idle window
					yield* TestClock.adjust(LAUNCH_POLICY.redeemWindowMs + DAY)
					expect(yield* daemonPrincipal(daemon.token)).not.toBeNull()
					for (let window = 0; window < usedWindows; window++) {
						yield* TestClock.adjust(DAEMON_POLICY.idleMs - DAY)
						// Then it keeps authenticating, past the minting session's 90-day expiry
						expect(yield* daemonPrincipal(daemon.token)).not.toBeNull()
					}
				}),
			))
	})

	it('stops an expired session at its idle deadline', async () => {
		const session = await run(mintCredential(database.db, { kind: 'session', userId: otherMemberId }))
		await database.db
			.update(credentials)
			.set({ idle_expires_at: Date.now() - 1 })
			.where(eq(credentials.id, session.credentialId))
		expect(await authenticate('apiUser', session.headers)).toBeNull()
	})
})
