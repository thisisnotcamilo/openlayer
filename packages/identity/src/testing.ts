// Public entry point `@openlayer/identity/testing`. The ledger and the directory are never faked:
// tests run the real Postgres code on their per-test database. Only the identity provider is fake.

import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { users } from '@openlayer/db/tables/users'
import { Effect } from 'effect'

import {
	type ClientKind,
	type DeviceClientKind,
	type DeviceLoginChallenge,
	type HostId,
	IdentityProviderUnavailableError,
	type IdentityStoreUnavailableError,
	LoginRejectedError,
	type MembershipStatus,
	type OrganizationRole,
	type UserId,
} from './domain'
import { makeCredentialLedger } from './internal/credential-ledger'
import { type IdentityDatabase, store } from './internal/database'
import type {
	DevicePollOutcome,
	IdentityProvider,
	SetupLinkPurpose,
	VerifiedIdentity,
} from './internal/identity-provider'
import { codeChallengeOf } from './internal/login'
import { newUserId } from './internal/uuid'
import { INVITATION_DEFAULT_EXPIRY_DAYS, DAY } from './policy'

export { codeChallengeOf }

/**
 * In-memory identity provider. It checks PKCE for real (S256 of the verifier must equal the
 * challenge the code was granted for) and the nonce, so login tests exercise the rules the real
 * provider enforces. Tests script outcomes and assert on what the API asked of it.
 */
export class FakeIdentityProvider implements IdentityProvider {
	readonly ensuredUsers: Array<{ email: string; subject: string }> = []
	readonly setupLinks: Array<{ subject: string; purpose: SetupLinkPurpose; url: string }> = []
	readonly loginEnabledChanges: Array<{ subject: string; enabled: boolean }> = []
	/** Sessions the provider holds, as browsers keep them in the Login UI cookie. */
	liveSessions = 0
	private readonly grants = new Map<string, { codeChallenge: string; identity: VerifiedIdentity }>()
	private readonly devicePolls = new Map<string, Array<DevicePollOutcome>>()
	private failNext = false
	private sequence = 0

	/** The provider will redeem `code` for `identity` when the verifier matches `codeChallenge`. */
	grantAuthorizationCode(input: {
		code: string
		codeChallenge: string
		identity: Partial<VerifiedIdentity> & { subject: string }
	}): void {
		this.grants.set(input.code, {
			codeChallenge: input.codeChallenge,
			identity: {
				email: `${input.identity.subject}@idp.test`,
				emailVerified: true,
				firstName: null,
				lastName: null,
				...input.identity,
			},
		})
	}

	scriptDevicePolls(deviceCode: string, outcomes: ReadonlyArray<DevicePollOutcome>): void {
		this.devicePolls.set(deviceCode, [...outcomes])
	}

	/** The next provider call fails as if the provider were down. */
	failNextCall(): void {
		this.failNext = true
	}

	private call<A, E>(run: () => Effect.Effect<A, E>): Effect.Effect<A, E | IdentityProviderUnavailableError> {
		return Effect.suspend((): Effect.Effect<A, E | IdentityProviderUnavailableError> => {
			if (!this.failNext) return run()
			this.failNext = false
			return Effect.fail(new IdentityProviderUnavailableError({ cause: 'scripted failure' }))
		})
	}

	authorizationUrl: IdentityProvider['authorizationUrl'] = (input) =>
		`https://idp.test/authorize?${new URLSearchParams(input).toString()}`

	redeemAuthorizationCode: IdentityProvider['redeemAuthorizationCode'] = ({ code, codeVerifier, expectedNonce }) =>
		this.call(() => {
			const grant = this.grants.get(code)
			this.grants.delete(code)
			if (!grant || codeChallengeOf(codeVerifier) !== grant.codeChallenge) {
				return Effect.fail(new LoginRejectedError({ reason: 'invalid_grant' }))
			}
			if (expectedNonce !== grant.codeChallenge)
				return Effect.fail(new LoginRejectedError({ reason: 'id_token_invalid' }))
			return Effect.succeed(grant.identity)
		})

	startDeviceAuthorization: IdentityProvider['startDeviceAuthorization'] = (client: DeviceClientKind) =>
		this.call(() => {
			this.sequence += 1
			const userCode = `CODE-${this.sequence}`
			return Effect.succeed({
				deviceCode: `device-${client}-${this.sequence}`,
				userCode,
				verificationUriComplete: `https://idp.test/ui/v2/login/device?user_code=${userCode}`,
				intervalSeconds: 5,
				expiresAt: Date.now() + 600_000,
			} satisfies DeviceLoginChallenge)
		})

	pollDeviceAuthorization: IdentityProvider['pollDeviceAuthorization'] = ({ deviceCode }) =>
		this.call(() => {
			const next = this.devicePolls.get(deviceCode)?.shift()
			return next ? Effect.succeed(next) : Effect.fail(new LoginRejectedError({ reason: 'device_code_expired' }))
		})

	logoutUrl: IdentityProvider['logoutUrl'] = ({ postLogoutRedirectUri }) =>
		`https://idp.test/end_session${postLogoutRedirectUri ? `?post_logout_redirect_uri=${encodeURIComponent(postLogoutRedirectUri)}` : ''}`

	ensureUser: IdentityProvider['ensureUser'] = ({ email }) =>
		this.call(() => {
			const existing = this.ensuredUsers.find((user) => user.email.toLowerCase() === email.toLowerCase())
			if (existing) return Effect.succeed({ subject: existing.subject })
			const subject = `idp-subject-${crypto.randomUUID()}`
			this.ensuredUsers.push({ email, subject })
			return Effect.succeed({ subject })
		})

	createSetupLink: IdentityProvider['createSetupLink'] = ({ subject, purpose }) =>
		this.call(() => {
			this.sequence += 1
			const url = `https://idp.test/setup/${purpose}/${subject}/${this.sequence}`
			this.setupLinks.push({ subject, purpose, url })
			return Effect.succeed({ url })
		})

	endAllSessions: IdentityProvider['endAllSessions'] = this.call(() => {
		const ended = this.liveSessions
		this.liveSessions = 0
		return Effect.succeed(ended)
	})

	setLoginEnabled: IdentityProvider['setLoginEnabled'] = (subject, enabled) =>
		this.call(() => {
			this.loginEnabledChanges.push({ subject, enabled })
			return Effect.void
		})
}

export interface IdentityFixture {
	readonly users?: ReadonlyArray<{
		readonly id?: UserId
		readonly email?: string
		readonly firstName?: string | null
		readonly lastName?: string | null
		readonly profilePictureUrl?: string | null
		/** Defaults to `subject-<id>`; null for a person the provider does not know yet. */
		readonly subject?: string | null
		readonly status?: 'active' | 'disabled'
	}>
	readonly memberships?: ReadonlyArray<{
		/** An index into `users`, or an existing user id. */
		readonly user: number | UserId
		readonly role?: OrganizationRole
		readonly status?: MembershipStatus
	}>
}

/** Rows a test starts from, written in one call. The check constraints guard them as they guard production writes. */
export function seedIdentity(
	db: IdentityDatabase,
	fixture: IdentityFixture,
): Effect.Effect<{ userIds: ReadonlyArray<UserId> }, IdentityStoreUnavailableError> {
	return store(() =>
		db.transaction(async (tx) => {
			const userIds: Array<UserId> = []
			for (const user of fixture.users ?? []) {
				const id = user.id ?? newUserId()
				await tx.insert(users).values({
					id,
					email: user.email ?? `${id.toLowerCase()}@example.test`,
					first_name: user.firstName ?? null,
					last_name: user.lastName ?? null,
					profile_picture_url: user.profilePictureUrl ?? null,
					idp_subject: user.subject === undefined ? `subject-${id}` : user.subject,
					status: user.status ?? 'active',
				})
				userIds.push(id)
			}
			const now = Date.now()
			for (const membership of fixture.memberships ?? []) {
				const status = membership.status ?? 'active'
				await tx.insert(organizationMemberships).values({
					user_id: pick(userIds, membership.user),
					role: membership.role ?? 'member',
					status,
					invitation_expires_at: status === 'invited' ? now + INVITATION_DEFAULT_EXPIRY_DAYS * DAY : null,
				})
			}
			return { userIds }
		}),
	)
}

function pick(ids: ReadonlyArray<string>, reference: number | string): string {
	if (typeof reference === 'string') return reference
	const id = ids[reference]
	if (id === undefined) throw new Error(`fixture reference ${reference} is out of range`)
	return id
}

export type MintedCredentialInput =
	| { readonly kind: 'session'; readonly userId: UserId; readonly client?: ClientKind }
	| { readonly kind: 'personal_access_token'; readonly userId: UserId }
	| { readonly kind: 'daemon'; readonly userId: UserId; readonly hostId: HostId }
	| { readonly kind: 'launch'; readonly userId: UserId }

/**
 * A real credential minted through the ledger, with the request headers that present it. Used by
 * the authorization-gate suite and the proxy tests, so gates run instead of being bypassed. A
 * launch token travels in the request body, so its headers are empty.
 */
export function mintCredential(
	db: IdentityDatabase,
	input: MintedCredentialInput,
): Effect.Effect<
	{ readonly token: string; readonly credentialId: string; readonly headers: Record<string, string> },
	IdentityStoreUnavailableError
> {
	const ledger = makeCredentialLedger(db)
	return Effect.gen(function* () {
		const client = input.kind === 'session' ? (input.client ?? 'cli') : 'cli'
		const session = yield* ledger.issueSession({ userId: input.userId, clientKind: client })
		if (input.kind === 'session') {
			return {
				token: session.token,
				credentialId: session.id,
				headers: { authorization: `Bearer ${session.token}` },
			}
		}
		const mintedBy = {
			kind: 'user',
			via: 'session',
			credentialId: session.id,
			userId: input.userId,
			role: 'member',
		} as const
		const issued = yield* ledger.issue(
			input.kind === 'personal_access_token'
				? { kind: 'personal_access_token', mintedBy, name: 'test token', lifetimeDays: 30 }
				: input.kind === 'daemon'
					? { kind: 'daemon', mintedBy, hostId: input.hostId }
					: { kind: 'launch', mintedBy },
		)
		if (typeof issued === 'string') return yield* Effect.die(new Error(`mintCredential refused: ${issued}`))
		const headers: Record<string, string> =
			input.kind === 'daemon'
				? { 'x-daemon-authorization': issued.token }
				: input.kind === 'personal_access_token'
					? { authorization: `Bearer ${issued.token}` }
					: {}
		return { token: issued.token, credentialId: issued.id, headers }
	})
}
