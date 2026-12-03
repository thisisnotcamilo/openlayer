import { randomBytes } from 'node:crypto'

import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { edgeRequestFromHeaders, makeAuthenticator } from '../src/authenticate'
import { makeIdentity } from '../src/index'
import { codeChallengeOf, FakeIdentityProvider, seedIdentity } from '../src/testing'
import { createIdentityTestDatabase, type IdentityTestDatabase } from './test-database'

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

let database: IdentityTestDatabase
let soloUser: string
let invitedUser: string
let expiredInvitee: string
let inactiveMember: string
let noMembershipUser: string
let disabledUser: string

beforeAll(async () => {
	database = await createIdentityTestDatabase()
	const seeded = await run(
		seedIdentity(database.db, {
			users: [{ firstName: 'Solo', lastName: 'User' }, {}, {}, {}, {}, { status: 'disabled' }],
			memberships: [
				{ user: 0, role: 'admin' },
				{ user: 1, status: 'invited' },
				{ user: 2, status: 'invited' },
				{ user: 3, status: 'inactive' },
				{ user: 5 },
			],
		}),
	)
	;[soloUser, invitedUser, expiredInvitee, inactiveMember, noMembershipUser, disabledUser] = seeded.userIds as [
		string,
		string,
		string,
		string,
		string,
		string,
	]
	await database.db
		.update(organizationMemberships)
		.set({ invitation_expires_at: 1 })
		.where(eq(organizationMemberships.user_id, expiredInvitee))
}, 60_000)

afterAll(() => database?.cleanup())

const pkcePair = () => {
	const codeVerifier = randomBytes(32).toString('base64url')
	return { codeVerifier, codeChallenge: codeChallengeOf(codeVerifier) }
}

function browserLogin(input: { subject: string; verifier?: string }) {
	const provider = new FakeIdentityProvider()
	const identity = makeIdentity({ db: database.db, identityProvider: provider })
	const { codeVerifier, codeChallenge } = pkcePair()
	const { authorizeUrl } = identity.login.beginBrowserLogin({
		client: 'web',
		redirectUri: 'https://app.test/auth/callback',
		codeChallenge,
		state: 'state-value-0123456789',
	})
	provider.grantAuthorizationCode({
		code: 'code-1',
		codeChallenge,
		identity: { subject: input.subject, firstName: 'Fresh' },
	})
	return {
		authorizeUrl,
		complete: identity.login.completeBrowserLogin({
			client: 'web',
			redirectUri: 'https://app.test/auth/callback',
			code: 'code-1',
			codeVerifier: input.verifier ?? codeVerifier,
		}),
	}
}

describe('login', () => {
	it('builds the authorize URL with the code challenge as the nonce', () => {
		const { authorizeUrl } = browserLogin({ subject: `subject-${soloUser}` })
		const params = new URL(authorizeUrl).searchParams
		expect(params.get('nonce')).toBe(params.get('codeChallenge'))
		expect(params.get('state')).toBe('state-value-0123456789')
	})

	it('signs a member in with a session the API accepts', async () => {
		const grant = await run(browserLogin({ subject: `subject-${soloUser}` }).complete)
		expect(grant.me).toEqual({
			user: expect.objectContaining({ id: soloUser, firstName: 'Fresh', displayName: 'Fresh User' }),
			role: 'admin',
			administers: true,
		})
		expect(grant.token).toMatch(/^ols_/)
		const principal = await run(
			makeAuthenticator(database.db).authenticate(
				'apiUser',
				edgeRequestFromHeaders(new Headers({ authorization: `Bearer ${grant.token}` }), new Set()),
			),
		)
		expect(principal).toMatchObject({ userId: soloUser, role: 'admin', via: 'session' })
	})

	it('accepts a pending invitation when the invitee signs in', async () => {
		// Given a person whose invitation has not expired
		// When they complete their first login
		const grant = await run(browserLogin({ subject: `subject-${invitedUser}` }).complete)

		// Then they are signed in as an active member
		expect(grant.me).toMatchObject({ user: { id: invitedUser }, role: 'member', administers: false })
		const [membership] = await database.db
			.select({ status: organizationMemberships.status })
			.from(organizationMemberships)
			.where(eq(organizationMemberships.user_id, invitedUser))
		expect(membership?.status).toBe('active')
	})

	it.each([
		['an expired invitation', () => expiredInvitee],
		['an inactive membership', () => inactiveMember],
		['no membership at all', () => noMembershipUser],
	])('rejects a person with %s as not a member', async (_scenario, userId) => {
		const error = await run(Effect.flip(browserLogin({ subject: `subject-${userId()}` }).complete))
		expect(error).toMatchObject({ _tag: 'LoginRejectedError', reason: 'not_a_member' })
	})

	it.each([
		[
			'a verifier that does not match the challenge',
			{ subject: `subject-placeholder`, verifier: 'x'.repeat(43) },
			'invalid_grant',
		],
		['an identity with no account', { subject: 'subject-nobody' }, 'no_account'],
	])('rejects %s', async (_scenario, input, reason) => {
		const error = await run(Effect.flip(browserLogin(input).complete))
		expect(error).toMatchObject({ _tag: 'LoginRejectedError', reason })
	})

	it('rejects a disabled user', async () => {
		const error = await run(Effect.flip(browserLogin({ subject: `subject-${disabledUser}` }).complete))
		expect(error).toMatchObject({ _tag: 'LoginRejectedError', reason: 'user_disabled' })
	})

	it('completes a device login after the provider reports the person approved it', async () => {
		const provider = new FakeIdentityProvider()
		const identity = makeIdentity({ db: database.db, identityProvider: provider })
		const challenge = await run(identity.login.beginDeviceLogin('cli'))
		expect(challenge.verificationUriComplete).toContain('/ui/v2/login/device')
		provider.scriptDevicePolls(challenge.deviceCode, [
			{ status: 'pending' },
			{ status: 'slow_down', intervalSeconds: 10 },
			{
				status: 'complete',
				identity: {
					subject: `subject-${soloUser}`,
					email: 'solo@example.test',
					emailVerified: true,
					firstName: null,
					lastName: null,
				},
			},
		])
		const poll = () => run(identity.login.pollDeviceLogin({ client: 'cli', deviceCode: challenge.deviceCode }))
		expect(await poll()).toEqual({ status: 'pending' })
		expect(await poll()).toEqual({ status: 'slow_down', intervalSeconds: 10 })
		expect(await poll()).toMatchObject({ status: 'complete', grant: { me: { user: { id: soloUser } } } })
	})
})
