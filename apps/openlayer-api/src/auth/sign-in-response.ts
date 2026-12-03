import type { ClientKind, LoginGrant } from '@openlayer/identity'
import { SESSION_COOKIE_NAME } from '@openlayer/identity/authenticate'

/** The web gets an httpOnly cookie; the desktop webview is cross-site to the API, so it gets a bearer. */
const COOKIE_CLIENTS: ReadonlySet<ClientKind> = new Set(['web'])

/**
 * An empty token with expiry 0 clears the cookie. The devstack serves the API and the Electric proxy on
 * sibling hosts, so OPENLAYER_SESSION_COOKIE_DOMAIN can widen the cookie to their parent domain.
 */
export function sessionCookieHeader(token: string, expiresAt: number): string {
	const domain = process.env.OPENLAYER_SESSION_COOKIE_DOMAIN
	const attributes = [
		`${SESSION_COOKIE_NAME}=${token}`,
		'HttpOnly',
		'Secure',
		'SameSite=Strict',
		'Path=/',
		`Expires=${new Date(expiresAt).toUTCString()}`,
	]
	if (domain) attributes.push(`Domain=${domain}`)
	return attributes.join('; ')
}

export function deliverLoginGrant(client: ClientKind, grant: LoginGrant, resHeaders: Headers | undefined) {
	const cookie = COOKIE_CLIENTS.has(client)
	if (cookie) resHeaders?.append('set-cookie', sessionCookieHeader(grant.token, grant.expiresAt))
	return {
		session: cookie ? null : grant.token,
		idleExpiresAt: grant.idleExpiresAt,
		expiresAt: grant.expiresAt,
		me: grant.me,
	}
}
