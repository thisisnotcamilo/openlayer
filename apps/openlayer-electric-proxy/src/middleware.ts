import { isDeepStrictEqual } from 'node:util'

import {
	edgeRequestFromHeaders,
	isIdentityCredential,
	isPreviousReleaseDaemonCredential,
	makeAuthenticator,
	type Principal,
} from '@openlayer/identity/authenticate'
import { DAEMON_CLI_VERSION_FLOOR } from '@openlayer/openlayer-api-contract/daemon/version-floor'
import { Effect, Exit } from 'effect'
import { createMiddleware } from 'hono/factory'
import { StatusCodes } from 'http-status-codes'

import type { AccessRecheck, AppConfig, SimpleAuthContext } from './app-config'

function toSimpleAuthContext(principal: Principal | null): SimpleAuthContext | null {
	if (principal === null) return null
	return principal.kind === 'daemon'
		? { userId: principal.userId, hostId: principal.hostId }
		: { userId: principal.userId }
}

/**
 * A request authenticates when it arrives, but an SSE stream or a long-poll stays open far longer.
 * Before such a response delivers a chunk more than this long after its last successful check, it
 * authenticates again, repeats the route's `recheckAccess` when it set one, and ends its body on any
 * other answer. A revocation, a removal or a
 * deactivation therefore stops delivery within this interval, and the client's next request gets 401.
 * shortcut: a body ended before its first chunk keeps the upstream Content-Length, so its client waits for
 * the keep-alive timeout before it retries; replace that response with a 401 if an upstream long-poll ever
 * holds longer than this interval.
 */
const REAUTHENTICATION_INTERVAL_MS = 30_000

/**
 * The API's DAEMON_UPDATE_REQUIRED answer. A 401 would count toward the daemon's revoked-credential
 * shutdown, which every heartbeat the API still accepts resets, so the daemon would retry forever; a 426
 * is an error it logs with this body and backs off from.
 */
const daemonUpdateRequired = {
	defined: true,
	code: 'DAEMON_UPDATE_REQUIRED',
	status: StatusCodes.UPGRADE_REQUIRED,
	message: `Update the openlayer CLI on this host to ${DAEMON_CLI_VERSION_FLOOR} or later, then run \`openlayer login\` and restart the daemon.`,
	data: { minimumVersion: DAEMON_CLI_VERSION_FLOOR },
}

/**
 * Creates an auth middleware. If testAuthContext is provided, it bypasses
 * real auth validation and uses the provided context directly (for testing).
 */
export const createAuthMiddleware = (config: AppConfig) => {
	const allowedOrigins = config.allowedOrigins ?? new Set<string>()
	const reauthenticationIntervalMs = config.reauthenticationIntervalMs ?? REAUTHENTICATION_INTERVAL_MS
	// Built on the first ledger credential, so requests that never present one never read config.db.
	let authenticator: ReturnType<typeof makeAuthenticator> | undefined

	return createMiddleware(async (c, next) => {
		// Test mode: bypass auth and use provided context
		if (config.testAuthContext) {
			c.set('authContext', config.testAuthContext)
			return next()
		}

		const edgeRequest = edgeRequestFromHeaders(c.req.raw.headers, allowedOrigins)
		const presented =
			edgeRequest.daemonToken ??
			edgeRequest.bearerToken ??
			(edgeRequest.originAllowed ? edgeRequest.sessionCookie : null)
		// Anything without a ledger prefix is refused before the authenticator, which would read config.db.
		if (presented === null || !isIdentityCredential(presented)) return c.newResponse(null, StatusCodes.UNAUTHORIZED)
		const authenticate = () =>
			Effect.runPromiseExit((authenticator ??= makeAuthenticator(config.db)).authenticate('proxy', edgeRequest))
		let authenticatedAt = Date.now()
		const exit = await authenticate()
		if (Exit.isFailure(exit)) return c.newResponse(null, StatusCodes.SERVICE_UNAVAILABLE)
		const authContext = toSimpleAuthContext(exit.value)
		if (!authContext) return c.newResponse(null, StatusCodes.UNAUTHORIZED)
		if (edgeRequest.daemonToken !== null && isPreviousReleaseDaemonCredential(edgeRequest.daemonToken))
			return c.json(daemonUpdateRequired, StatusCodes.UPGRADE_REQUIRED)
		c.set('authContext', authContext)
		await next()
		if (!c.res.body) return
		const recheckAccess: AccessRecheck | undefined = c.get('recheckAccess')

		const stillAuthenticated = async () => {
			if (Date.now() - authenticatedAt < reauthenticationIntervalMs) return true
			const startedAt = Date.now()
			const recheck = await authenticate()
			// The route authorized this response for authContext, so a different context ends it too.
			if (Exit.isFailure(recheck) || !isDeepStrictEqual(toSimpleAuthContext(recheck.value), authContext))
				return false
			if (recheckAccess && !(await recheckAccess())) return false
			authenticatedAt = startedAt
			return true
		}
		c.res = new Response(
			c.res.body.pipeThrough(
				new TransformStream({
					async transform(chunk, controller) {
						if (await stillAuthenticated()) controller.enqueue(chunk)
						else controller.terminate()
					},
				}),
			),
			c.res,
		)
	})
}

/**
 * Mounted on every user shape and user stream after the auth middleware. A daemon credential reads only
 * the daemon routes (its host's sessions, tasks, and approvals, `/v2/daemon/*`, and the streams of the
 * sessions and tasks it runs), so a daemon on one host cannot read what its user sees elsewhere.
 */
export const userCredentialsOnly = createMiddleware<{ Variables: { authContext: SimpleAuthContext } }>(
	async (c, next) => {
		if (c.var.authContext.hostId !== undefined) return c.newResponse(null, StatusCodes.FORBIDDEN)
		await next()
	},
)

/** Mounted on every `/daemon/*` shape after the auth middleware; the handler can then read `hostId` as set. */
export const daemonCredentialsOnly = createMiddleware<{
	Variables: { authContext: SimpleAuthContext & { hostId: string } }
}>(async (c, next) => {
	if (!c.var.authContext.hostId) return c.json({ error: 'hostId required in daemon token' }, StatusCodes.BAD_REQUEST)
	await next()
})

/**
 * Declares every response from a route untransformable by intermediaries:
 * `no-transform` is what opts the route out of the app-level compress
 * middleware (and any compliant proxy/CDN transform) — a buffering transform
 * would hold a stream's incremental chunks back. Mount this on any streaming
 * route and the compression exclusion follows automatically; no path list.
 *
 * Only the transform contract is ours — the upstream's caching policy
 * (no-store vs no-cache vs public, max-age) passes through untouched.
 * Cache-Control is a list header, so append() composes correctly.
 */
export const noTransformResponses = createMiddleware(async (c, next) => {
	await next()
	if (!(c.res.headers.get('Cache-Control') ?? '').toLowerCase().includes('no-transform')) {
		c.res.headers.append('Cache-Control', 'no-transform')
	}
	c.res.headers.set('X-Accel-Buffering', 'no')
})
