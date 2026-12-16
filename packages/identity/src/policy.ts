// Every lifetime and capability knob. Each table is `satisfies Record<Key, ...>`, so adding a
// client kind, edge or role fails the build until its row exists.

import type { ClientKind, CredentialKind, OrganizationRole } from './domain'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

interface SessionLifetime {
	/** The session ends after this long without a request. Slides on use. */
	readonly idleMs: number
	/** The session ends this long after login, used or not. */
	readonly absoluteMs: number
}

/**
 * Decision P2-3: sliding sessions, 7 days idle in a browser, the desktop app or the TUI, 30 days for
 * the CLI and plugins.
 */
export const SESSION_POLICY = {
	web: { idleMs: 7 * DAY, absoluteMs: 90 * DAY },
	desktop: { idleMs: 7 * DAY, absoluteMs: 90 * DAY },
	cli: { idleMs: 30 * DAY, absoluteMs: 90 * DAY },
	plugin: { idleMs: 30 * DAY, absoluteMs: 90 * DAY },
	tui: { idleMs: 7 * DAY, absoluteMs: 90 * DAY },
} as const satisfies Record<ClientKind, SessionLifetime>

/** Sliding expiry and last_used_at are written at most this often per credential. */
export const TOUCH_INTERVAL_MS = 5 * MINUTE

/**
 * Decision P2-1: a daemon credential has no absolute expiry and is not capped by its minter. It
 * lives while its user is an active member and it is used within every idle
 * window, which slides on use, so an online daemon never needs a renewal call.
 */
export const DAEMON_POLICY = { idleMs: 14 * DAY } as const

/** A launch token is redeemable once, within this window. */
export const LAUNCH_POLICY = { redeemWindowMs: 24 * HOUR } as const

const PERSONAL_ACCESS_TOKEN_LIFETIME_DAYS = [7, 14, 30, 60, 90] as const
export type PersonalAccessTokenLifetimeDays = (typeof PERSONAL_ACCESS_TOKEN_LIFETIME_DAYS)[number]

/** Personal access tokens never pass admin gates. */
export const PERSONAL_ACCESS_TOKEN_ROLE_CAP = 'member' as const satisfies OrganizationRole

export type Edge = 'apiUser' | 'apiDaemon' | 'proxy'

/** Which credential each edge accepts: the proxy rejects personal access tokens, the daemon plane takes only daemon credentials. */
export const EDGE_ACCEPTS = {
	apiUser: ['session', 'personal_access_token'],
	apiDaemon: ['daemon'],
	proxy: ['session', 'daemon'],
} as const satisfies Record<Edge, ReadonlyArray<CredentialKind>>

interface RoleCapabilities {
	readonly administersOrganization: boolean
}

/** Decision P2-2: admin and member. The one answer to "is this an administrator". */
const ROLE_CAPABILITIES = {
	admin: { administersOrganization: true },
	member: { administersOrganization: false },
} as const satisfies Record<OrganizationRole, RoleCapabilities>

export const administersOrganization = (role: OrganizationRole): boolean =>
	ROLE_CAPABILITIES[role].administersOrganization

export const ADMINISTRATOR_ROLES: ReadonlyArray<OrganizationRole> = (
	Object.keys(ROLE_CAPABILITIES) as Array<OrganizationRole>
).filter(administersOrganization)

export const INVITATION_DEFAULT_EXPIRY_DAYS = 7
