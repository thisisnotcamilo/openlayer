// The port to the identity provider: five login methods and four admin methods. Roles,
// memberships, membership deactivation and removal never reach the provider. This is the
// only interface tests fake.

import type { Effect } from 'effect'

import type {
	BrowserClientKind,
	DeviceClientKind,
	DeviceLoginChallenge,
	IdentityProviderUnavailableError,
	LoginRejectedError,
} from '../domain'

/** The provider's user id, stored in users.idp_subject. Stable across issuer URL changes. */
type IdentityProviderSubject = string

/** Produced only after full ID-token verification of a token the API fetched itself. */
export interface VerifiedIdentity {
	readonly subject: IdentityProviderSubject
	readonly email: string
	readonly emailVerified: boolean
	readonly firstName: string | null
	readonly lastName: string | null
}

export type DevicePollOutcome =
	| { readonly status: 'pending' }
	| { readonly status: 'slow_down'; readonly intervalSeconds: number }
	| { readonly status: 'complete'; readonly identity: VerifiedIdentity }

export type SetupLinkPurpose = 'invite' | 'password_reset'

export interface IdentityProvider {
	/** Pure. The nonce equals the PKCE code challenge. */
	readonly authorizationUrl: (input: {
		client: BrowserClientKind
		redirectUri: string
		codeChallenge: string
		state: string
		nonce: string
	}) => string

	/**
	 * Redeems the code with the client's PKCE verifier and verifies the ID token. A failed
	 * redemption does not consume the code at the provider, so callers never retry it blindly.
	 */
	readonly redeemAuthorizationCode: (input: {
		client: BrowserClientKind
		redirectUri: string
		code: string
		codeVerifier: string
		expectedNonce: string
	}) => Effect.Effect<VerifiedIdentity, LoginRejectedError | IdentityProviderUnavailableError>

	readonly startDeviceAuthorization: (
		client: DeviceClientKind,
	) => Effect.Effect<DeviceLoginChallenge, IdentityProviderUnavailableError>

	readonly pollDeviceAuthorization: (input: {
		client: DeviceClientKind
		deviceCode: string
	}) => Effect.Effect<DevicePollOutcome, LoginRejectedError | IdentityProviderUnavailableError>

	/** Pure. Where a browser goes to end the provider's own session on sign-out. */
	readonly logoutUrl: (input: { postLogoutRedirectUri: string | null }) => string

	/** Idempotent by email: returns the existing subject when the provider already has the person. */
	readonly ensureUser: (input: {
		email: string
		firstName: string | null
		lastName: string | null
	}) => Effect.Effect<{ subject: IdentityProviderSubject }, IdentityProviderUnavailableError>

	/** There is no mail server, so this returns a one-time link an admin hands to the person. */
	readonly createSetupLink: (input: {
		subject: IdentityProviderSubject
		purpose: SetupLinkPurpose
	}) => Effect.Effect<{ url: string }, IdentityProviderUnavailableError>

	/**
	 * Ends every provider session of every person, so no browser that kept one signs in again
	 * without the password. Returns how many it ended. Used only by the operator's revoke-all.
	 */
	readonly endAllSessions: Effect.Effect<number, IdentityProviderUnavailableError>

	/** Global lockout, used only when an operator disables a user. */
	readonly setLoginEnabled: (
		subject: IdentityProviderSubject,
		enabled: boolean,
	) => Effect.Effect<void, IdentityProviderUnavailableError>
}
