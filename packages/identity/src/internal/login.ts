// Both login flows: provider, then Directory.recordLogin, then the membership check (accepting a
// pending invitation), then a ledger session. Holds no state: the PKCE verifier and `state` stay with the client, the device
// code with the CLI.

import { createHash } from 'node:crypto'

import { Effect } from 'effect'

import {
	type BrowserClientKind,
	type ClientKind,
	type DeviceClientKind,
	type DeviceLoginChallenge,
	type DeviceLoginPoll,
	type IdentityProviderUnavailableError,
	type IdentityStoreUnavailableError,
	type LoginGrant,
	LoginRejectedError,
	type Me,
	type OrganizationRole,
	type UserProfile,
} from '../domain'
import { administersOrganization } from '../policy'
import type { CredentialLedger } from './credential-ledger'
import type { Directory } from './directory'
import type { IdentityProvider, VerifiedIdentity } from './identity-provider'

type LoginFailure = LoginRejectedError | IdentityProviderUnavailableError | IdentityStoreUnavailableError

export interface Login {
	/**
	 * The API builds the authorize URL, so clients carry no provider client id or issuer. The nonce
	 * is the code challenge; completion recomputes it from the verifier, which binds the ID token
	 * to this PKCE pair with nothing extra for the client to keep.
	 */
	readonly beginBrowserLogin: (input: {
		readonly client: BrowserClientKind
		readonly redirectUri: string
		readonly codeChallenge: string
		readonly state: string
	}) => { readonly authorizeUrl: string }

	/**
	 * A pending, unexpired invitation is accepted here: redeeming the setup link already proved the
	 * person holds the invited email. Without an active membership after that, login fails with
	 * not_a_member.
	 */
	readonly completeBrowserLogin: (input: {
		readonly client: BrowserClientKind
		readonly redirectUri: string
		readonly code: string
		readonly codeVerifier: string
	}) => Effect.Effect<LoginGrant, LoginFailure>

	readonly beginDeviceLogin: (
		client: DeviceClientKind,
	) => Effect.Effect<DeviceLoginChallenge, IdentityProviderUnavailableError>

	/** The CLI calls this every intervalSeconds with its device code. */
	readonly pollDeviceLogin: (input: {
		readonly client: DeviceClientKind
		readonly deviceCode: string
	}) => Effect.Effect<DeviceLoginPoll, LoginFailure>
}

/** PKCE S256: base64url(SHA-256(verifier)). */
export function codeChallengeOf(codeVerifier: string): string {
	return createHash('sha256').update(codeVerifier).digest('base64url')
}

export function meOf(user: UserProfile, role: OrganizationRole): Me {
	return { user, role, administers: administersOrganization(role) }
}

export function makeLogin(input: {
	readonly identityProvider: IdentityProvider
	readonly directory: Directory
	readonly ledger: CredentialLedger
}): Login {
	const { identityProvider, directory, ledger } = input

	const grantFor = (identity: VerifiedIdentity, client: ClientKind) =>
		Effect.gen(function* () {
			const user = yield* directory.recordLogin(identity)
			let member = yield* directory.getMember({ userId: user.id })
			if (member?.status === 'invited' && !member.invitationExpired) {
				const accepted = yield* directory.change(
					{ kind: 'user', userId: user.id },
					{ type: 'acceptInvitation', membershipId: member.membershipId },
				)
				if (accepted.ok) member = accepted.member
			}
			if (member?.status !== 'active') return yield* new LoginRejectedError({ reason: 'not_a_member' })
			const session = yield* ledger.issueSession({ userId: user.id, clientKind: client })
			return {
				token: session.token,
				idleExpiresAt: session.idleExpiresAt,
				expiresAt: session.expiresAt,
				me: meOf(user, member.role),
			} satisfies LoginGrant
		})

	return {
		beginBrowserLogin: ({ client, redirectUri, codeChallenge, state }) => ({
			authorizeUrl: identityProvider.authorizationUrl({
				client,
				redirectUri,
				codeChallenge,
				state,
				nonce: codeChallenge,
			}),
		}),
		completeBrowserLogin: ({ client, redirectUri, code, codeVerifier }) =>
			Effect.gen(function* () {
				const identity = yield* identityProvider.redeemAuthorizationCode({
					client,
					redirectUri,
					code,
					codeVerifier,
					expectedNonce: codeChallengeOf(codeVerifier),
				})
				return yield* grantFor(identity, client)
			}),
		beginDeviceLogin: (client) => identityProvider.startDeviceAuthorization(client),
		pollDeviceLogin: ({ client, deviceCode }) =>
			Effect.gen(function* () {
				const outcome = yield* identityProvider.pollDeviceAuthorization({ client, deviceCode })
				if (outcome.status !== 'complete') return outcome
				return {
					status: 'complete',
					grant: yield* grantFor(outcome.identity, client),
				} as const
			}),
	}
}
