// Domain types. No wire, SDK, OIDC or row type crosses this boundary: procedures map these to the
// oRPC contract, and the internal modules map rows to these.

import type { ClientKind, CredentialKind } from '@openlayer/db/tables/credentials'
import type { MembershipStatus, OrganizationRole } from '@openlayer/db/tables/organization-memberships'
import { Data } from 'effect'

import type { PersonalAccessTokenLifetimeDays } from './policy'

export type { ClientKind, CredentialKind, MembershipStatus, OrganizationRole }

export type UserId = string
export type CredentialId = string
export type HostId = string

export type BrowserClientKind = Extract<ClientKind, 'web' | 'desktop'>
export type DeviceClientKind = Extract<ClientKind, 'cli' | 'plugin' | 'tui'>

// Role and membership are read from Postgres on every request, so a demotion, deactivation or
// removal applies on the next request.

export type UserCredentialKind = Extract<CredentialKind, 'session' | 'personal_access_token'>

/** A user with an active membership. A credential whose user has none resolves to no principal. */
export interface OrganizationPrincipal {
	readonly kind: 'user'
	/** For audit and minting rules. Authorization never branches on it. */
	readonly via: UserCredentialKind
	readonly credentialId: CredentialId
	readonly userId: UserId
	/** Membership role, capped at PERSONAL_ACCESS_TOKEN_ROLE_CAP for personal access tokens. */
	readonly role: OrganizationRole
}

export interface DaemonPrincipal {
	readonly kind: 'daemon'
	readonly userId: UserId
	readonly hostId: HostId
}

export type Principal = OrganizationPrincipal | DaemonPrincipal

/** Only a session mints a personal access token, so "a token mints a token" does not typecheck. */
export type SessionPrincipal = OrganizationPrincipal & { readonly via: 'session' }

export const isSessionPrincipal = (principal: OrganizationPrincipal): principal is SessionPrincipal =>
	principal.via === 'session'

export interface UserProfile {
	readonly id: UserId
	readonly email: string
	readonly firstName: string | null
	readonly lastName: string | null
	readonly profilePictureUrl: string | null
	/** First and last name, else the first name, else the email local part. */
	readonly displayName: string
}

export interface Member {
	readonly membershipId: string
	readonly user: UserProfile
	readonly role: OrganizationRole
	readonly status: MembershipStatus
	readonly invitedByUserId: UserId | null
	readonly invitationExpiresAt: number | null
	/** Status is `invited` and the invitation has expired. */
	readonly invitationExpired: boolean
	readonly createdAt: number
	readonly updatedAt: number
}

/** Everything a client renders its signed-in state from. */
export interface Me {
	readonly user: UserProfile
	readonly role: OrganizationRole
	readonly administers: boolean
}

/**
 * What a completed login returns to the procedure, which decides delivery: an httpOnly cookie for
 * web, the response body for desktop, cli, plugin and tui.
 */
export interface LoginGrant {
	readonly token: string
	readonly idleExpiresAt: number
	readonly expiresAt: number
	readonly me: Me
}

export interface DeviceLoginChallenge {
	readonly deviceCode: string
	readonly userCode: string
	readonly verificationUriComplete: string
	readonly intervalSeconds: number
	readonly expiresAt: number
}

export type DeviceLoginPoll =
	| { readonly status: 'pending' }
	| { readonly status: 'slow_down'; readonly intervalSeconds: number }
	| { readonly status: 'complete'; readonly grant: LoginGrant }

/**
 * Who performs a directory write. `user` is a person acting for themselves (login accepting
 * their invitation). `operator` is an operator command run on the host: it skips the admin check and
 * the self-change guard, never the last-admin guard.
 */
export type Actor =
	| { readonly kind: 'member'; readonly principal: OrganizationPrincipal }
	| { readonly kind: 'user'; readonly userId: UserId }
	| { readonly kind: 'operator'; readonly reason: string }

// Refusals are values the procedures map to contract errors; unavailability is an error.

export class IdentityStoreUnavailableError extends Data.TaggedError('IdentityStoreUnavailableError')<{
	readonly cause: unknown
}> {}

export class IdentityProviderUnavailableError extends Data.TaggedError('IdentityProviderUnavailableError')<{
	readonly cause: unknown
}> {}

export type LoginRejection =
	| 'no_account'
	| 'user_disabled'
	| 'invalid_grant'
	| 'id_token_invalid'
	| 'access_denied'
	| 'device_code_expired'
	/** Signed in at the provider, but holds no active membership and no pending invitation. */
	| 'not_a_member'

export class LoginRejectedError extends Data.TaggedError('LoginRejectedError')<{
	readonly reason: LoginRejection
}> {}

export type IssueRefusal =
	| 'minter_not_allowed'
	| 'host_owned_by_other_user'
	| 'launch_token_invalid_or_used'
	| 'not_a_member'

export type MembershipRefusal =
	| 'not_admin'
	| 'self_change'
	| 'last_admin'
	| 'not_found'
	| 'already_member'
	| 'invitation_expired'
	| 'not_invitee'
	| 'status_unchanged'
	/** The person has signed in before: only the operator issues their password links. */
	| 'has_account'

/** List view for tokens, sessions and hosts. Never holds secret material. */
export interface CredentialSummary {
	readonly id: CredentialId
	readonly kind: CredentialKind
	readonly name: string | null
	readonly clientKind: ClientKind | null
	readonly hostId: HostId | null
	/** Derived from the id (`olp_1a2b3c4d...`); no secret characters are stored or shown. */
	readonly obfuscatedValue: string
	readonly createdAt: number
	readonly expiresAt: number | null
	readonly lastUsedAt: number | null
}

/** Every mint a procedure may ask for. Sessions are absent: only login mints them. */
export type CredentialRequest =
	| {
			readonly kind: 'personal_access_token'
			readonly mintedBy: SessionPrincipal
			readonly name: string
			readonly lifetimeDays: PersonalAccessTokenLifetimeDays
	  }
	| { readonly kind: 'daemon'; readonly mintedBy: OrganizationPrincipal; readonly hostId: HostId }
	| { readonly kind: 'launch'; readonly mintedBy: OrganizationPrincipal }
	| { readonly kind: 'daemon_from_launch'; readonly launchToken: string; readonly hostId: HostId }

export interface IssuedCredential {
	readonly id: CredentialId
	readonly token: string
	readonly expiresAt: number | null
	readonly idleExpiresAt: number | null
}

export type CredentialRevocation =
	| { readonly credentialId: CredentialId; readonly ownerUserId: UserId }
	/** Every daemon credential of one host. */
	| { readonly hostId: HostId; readonly ownerUserId: UserId }
