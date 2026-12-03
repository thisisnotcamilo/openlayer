import type { OrganizationPrincipal } from '@openlayer/identity'
import {
	allowedOriginsFromEnvironment,
	Authenticator,
	type Edge,
	type EdgeRequest,
	edgeRequestFromHeaders,
	isPreviousReleaseDaemonCredential,
} from '@openlayer/identity/authenticate'
import { Effect } from 'effect'

import type { AppRuntime } from '../effects/app-runtime'
import { logger } from '../logger'
import { isHostBelowDaemonVersionFloor } from './daemon-version-floor'

export type AuthContext = Omit<OrganizationPrincipal, 'kind'>

export type DaemonAuthContext = {
	userId: string
	hostId: string
	/** The host last heartbeated from a daemon older than `DAEMON_CLI_VERSION_FLOOR`, or the caller holds a credential from before the single-team release. */
	belowVersionFloor: boolean
}

const authenticateIdentity = <E extends Edge>(edge: E, request: EdgeRequest) =>
	Effect.gen(function* () {
		const authenticator = yield* Authenticator
		return yield* authenticator.authenticate(edge, request)
	})

/** A bearer, or the session cookie on a request from an allowed origin. Throws when the identity store is unavailable. */
export async function getAuthContext(req: Request, runtime: AppRuntime): Promise<AuthContext | null> {
	try {
		const edgeRequest = edgeRequestFromHeaders(req.headers, allowedOriginsFromEnvironment(process.env))
		if (edgeRequest.bearerToken === null && edgeRequest.sessionCookie === null) {
			logger.warn('Missing authorization header')
			return null
		}
		const principal = await runtime.runPromise(authenticateIdentity('apiUser', edgeRequest))
		return principal === null
			? null
			: {
					userId: principal.userId,
					role: principal.role,
					via: principal.via,
					credentialId: principal.credentialId,
				}
	} catch (error) {
		logger.error(error, 'Error getting auth context')
		throw error
	}
}

/** Only ledger daemon credentials pass. Throws when the identity store or database is unavailable, so the caller can answer 503. */
export async function getDaemonAuthContext(req: Request, runtime: AppRuntime): Promise<DaemonAuthContext | null> {
	const edgeRequest = edgeRequestFromHeaders(req.headers, new Set())
	if (edgeRequest.daemonToken === null) {
		logger.warn('Missing daemon authorization header')
		return null
	}
	const principal = await runtime.runPromise(authenticateIdentity('apiDaemon', edgeRequest))
	if (principal === null) return null
	const host = { userId: principal.userId, hostId: principal.hostId }
	return {
		...host,
		belowVersionFloor:
			isPreviousReleaseDaemonCredential(edgeRequest.daemonToken) ||
			(await runtime.runPromise(isHostBelowDaemonVersionFloor(host))),
	}
}
