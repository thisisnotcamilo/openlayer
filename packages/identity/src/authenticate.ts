// Public entry point `@openlayer/identity/authenticate`, used by the API and the Electric proxy. It
// imports no provider code and needs no provider configuration, so a provider outage never affects
// a request after login. This is the only code that reads auth headers or cookies.

import { DAEMON_CREDENTIAL_PREFIX, readDaemonCredentialIdentity } from '@openlayer/schemas/effect/daemon/credential'
import { Context, Effect } from 'effect'

import type { DaemonPrincipal, IdentityStoreUnavailableError, OrganizationPrincipal, Principal } from './domain'
import { makeCredentialLedger } from './internal/credential-ledger'
import type { IdentityDatabase } from './internal/database'
import { credentialKindOf } from './internal/token-codec'
import { EDGE_ACCEPTS, type Edge } from './policy'

export type { DaemonPrincipal, IdentityStoreUnavailableError, OrganizationPrincipal, Principal } from './domain'
export type { IdentityDatabase } from './internal/database'
export { administersOrganization, EDGE_ACCEPTS, type Edge } from './policy'

export const SESSION_COOKIE_NAME = 'openlayer_session'

/** Parsed once per request, so header parsing exists in one place. */
export interface EdgeRequest {
	readonly bearerToken: string | null
	readonly daemonToken: string | null
	/** The `openlayer_session` cookie (web). */
	readonly sessionCookie: string | null
	/** The Origin header is in the allowlist. A cookie without an allowed Origin is ignored (CSRF). */
	readonly originAllowed: boolean
}

export function edgeRequestFromHeaders(headers: Headers, allowedOrigins: ReadonlySet<string>): EdgeRequest {
	const origin = headers.get('origin')
	return {
		bearerToken: headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1] ?? null,
		daemonToken: headers.get('x-daemon-authorization') || null,
		sessionCookie: cookieValue(headers.get('cookie'), SESSION_COOKIE_NAME),
		originAllowed: origin !== null && allowedOrigins.has(origin),
	}
}

/**
 * Browser origins whose requests may carry the session cookie, as the Origin header spells them:
 * APP_ORIGIN and the comma-separated OPENLAYER_ALLOWED_ORIGINS (the desktop webview).
 * The API and the Electric proxy read the same variables, so both edges accept the same origins.
 */
export function allowedOriginsFromEnvironment(
	environment: Readonly<Record<string, string | undefined>>,
): ReadonlySet<string> {
	const configured = [environment.APP_ORIGIN, ...(environment.OPENLAYER_ALLOWED_ORIGINS ?? '').split(',')]
	return new Set(
		configured.map((origin) => (origin ?? '').trim().replace(/\/$/, '')).filter((origin) => origin !== ''),
	)
}

function cookieValue(header: string | null, name: string): string | null {
	for (const part of header?.split(';') ?? []) {
		const [key, ...value] = part.trim().split('=')
		if (key === name && value.length > 0) return value.join('=') || null
	}
	return null
}

/** True when a token has a ledger prefix, so an edge can refuse any other token before it queries the ledger. */
export const isIdentityCredential = (token: string): boolean => credentialKindOf(token) !== null

/** True when a token has the launch token prefix, so the launch-token edge rejects anything else before the ledger. */
export const isLaunchToken = (token: string): boolean => credentialKindOf(token) === 'launch'

/**
 * A daemon credential minted before the server held one team: its identity segment names an organization and no
 * longer decodes. Its daemon must update and re-pair, and its CLI may report `dev`, which no version floor catches.
 */
export const isPreviousReleaseDaemonCredential = (token: string): boolean =>
	token.startsWith(DAEMON_CREDENTIAL_PREFIX) && readDaemonCredentialIdentity(token) === null

export type EdgePrincipal<E extends Edge> = E extends 'apiDaemon'
	? DaemonPrincipal
	: E extends 'apiUser'
		? OrganizationPrincipal
		: Principal

export class Authenticator extends Context.Service<
	Authenticator,
	{
		/**
		 * The caller of one request on one edge.
		 *   null:  unauthenticated. Missing, unknown, expired, revoked or consumed credential,
		 *          disabled user, no active membership, or a kind EDGE_ACCEPTS[edge] does not list, which is rejected by
		 *          prefix before any query, so an identity provider token never authenticates.
		 *   error: Postgres unavailable; callers answer 503.
		 * The daemon header wins on the proxy; a bearer wins over the cookie.
		 */
		readonly authenticate: <E extends Edge>(
			edge: E,
			request: EdgeRequest,
		) => Effect.Effect<EdgePrincipal<E> | null, IdentityStoreUnavailableError>
	}
>()('Authenticator') {}

export function makeAuthenticator(db: IdentityDatabase): typeof Authenticator.Service {
	const ledger = makeCredentialLedger(db)
	const tokenFor = (edge: Edge, request: EdgeRequest): string | null => {
		const cookie = request.originAllowed ? request.sessionCookie : null
		if (edge === 'apiDaemon') return request.daemonToken
		if (edge === 'proxy') return request.daemonToken ?? request.bearerToken ?? cookie
		return request.bearerToken ?? cookie
	}
	return {
		authenticate: <E extends Edge>(edge: E, request: EdgeRequest) =>
			Effect.gen(function* () {
				const token = tokenFor(edge, request)
				const kind = token === null ? null : credentialKindOf(token)
				if (token === null || kind === null || !(EDGE_ACCEPTS[edge] as ReadonlyArray<string>).includes(kind))
					return null
				const principal = yield* ledger.resolve(token)
				if (principal === null) return null
				if (edge === 'apiDaemon' && principal.kind !== 'daemon') return null
				if (edge === 'apiUser' && principal.kind !== 'user') return null
				// The two checks above narrow the principal to the edge's type, which TypeScript cannot follow through E.
				return principal as EdgePrincipal<E>
			}),
	}
}
