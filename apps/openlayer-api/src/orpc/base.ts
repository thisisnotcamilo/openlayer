import { administersOrganization, type OrganizationPrincipal } from '@openlayer/identity'
import { isLaunchToken } from '@openlayer/identity/authenticate'
import { OpenlayerApiContract, OpenlayerDaemonApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import { DAEMON_CLI_VERSION_FLOOR } from '@openlayer/openlayer-api-contract/daemon/version-floor'
import { implement, ORPCError } from '@orpc/server'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import z from 'zod/v4'

import type { AuthContext, DaemonAuthContext } from '../auth/context'
import type { AppRuntime } from '../effects/app-runtime'
import { sharesMetricsWithMembers } from '../effects/services/metrics/metrics-audience'
import type { ILinearService } from '../lib/linear-service'
import type { IS3Service } from '../lib/s3-service'
import { logger } from '../logger'

export type Services = {
	s3: IS3Service
	linear: ILinearService
	db: PostgresJsDatabase
	effectRuntime: AppRuntime
}

export type ApiContext = {
	auth: AuthContext | null
	services: Services
	headers?: Headers | Record<string, string | undefined>
	requestIp?: string
}

export const os = implement(OpenlayerApiContract).$context<ApiContext>()

/**
 * The effect-orpc bridge does not seed its runtime error map from the contract, so errors raised
 * via the `errors` bag (e.g. `errors.NOT_FOUND()`) arrive with `defined: false` even though the
 * contract declares them. Classify by status instead (see OPENLAYER-API-CD).
 */
export function isExpectedClientError(error: unknown): boolean {
	return error instanceof ORPCError && (error.defined || error.status < 500)
}

function captureUnexpected(error: unknown, path?: readonly string[]): void {
	if (isExpectedClientError(error)) return
	logger.error(error, { operation: path?.join('.'), route_group: path?.[0] })
}

export function organizationPrincipalOf(auth: AuthContext): OrganizationPrincipal {
	return { kind: 'user', ...auth }
}

const requireAuth = os.middleware(async ({ context, next, errors }) => {
	if (!context.auth) throw errors.UNAUTHORIZED()
	return next({ context: { auth: context.auth, services: context.services } })
})

export const apiBase = os.use(requireAuth).use(async ({ context, next, path }) => {
	try {
		return await next({ context })
	} catch (error) {
		captureUnexpected(error, path)
		throw error
	}
})

export const apiBasePublic = os.use(async ({ context, next, path }) => {
	try {
		return await next({ context })
	} catch (error) {
		captureUnexpected(error, path)
		throw error
	}
})

export const apiBaseSyncV2 = os.use(requireAuth).use(async ({ context, next }) => {
	try {
		return await next({ context })
	} catch (error) {
		captureUnexpected(error)
		throw error
	}
})

export function isOrganizationAdmin(auth: Pick<AuthContext, 'role'>): boolean {
	return administersOrganization(auth.role)
}

export const apiBaseForOrganizationAdmin = os
	.use(requireAuth)
	.use(async ({ context, next, errors }) => {
		if (!isOrganizationAdmin(context.auth)) {
			throw errors.FORBIDDEN()
		}
		return next({ context })
	})
	.use(async ({ context, next }) => {
		try {
			return await next({ context })
		} catch (error) {
			captureUnexpected(error)
			throw error
		}
	})

/**
 * Every metrics endpoint that exposes per-member cost/output aggregates must derive from this base:
 * skipping the audience gate is a data-exposure bug.
 */
export const apiBaseForAdvancedMetrics = apiBase
	.use(async ({ context, next, errors }) => {
		const shares = await sharesMetricsWithMembers(context.services.effectRuntime, {
			isAdmin: isOrganizationAdmin(context.auth),
		})
		if (!shares) throw errors.FORBIDDEN()
		return next({ context })
	})
	.use(async ({ context, next, path }, input) => {
		try {
			return await next({ context })
		} catch (error) {
			const procedure = path.join('.')
			logger.error({ error, input }, `${procedure} query failed`)
			throw error
		}
	})

const LaunchTokenEnvelope = z.object({ launchToken: z.string() }).passthrough()

/**
 * Only rejects non-launch tokens. The procedure must still present the token to the credential
 * ledger, which is the real check and consumes it.
 */
export const apiBaseLaunchToken = os
	.use(
		os.middleware(async ({ context, next, errors }, input) => {
			const parsedInput = LaunchTokenEnvelope.safeParse(input)
			if (!parsedInput.success || !isLaunchToken(parsedInput.data.launchToken)) throw errors.UNAUTHORIZED()
			return next({ context: { services: context.services } })
		}),
	)
	.use(async ({ context, next }) => {
		try {
			return await next({ context })
		} catch (error) {
			captureUnexpected(error)
			throw error
		}
	})

export type { DaemonAuthContext } from '../auth/context'

export type DaemonContext = {
	auth: DaemonAuthContext | null
	services: Services
}

/**
 * Host lifecycle routes stay open below the floor: the heartbeat records the version the app shows
 * and delivers the update request that lifts the host above it, and shutdown marks the host offline.
 */
export const daemonUpdateRequiredData = { minimumVersion: DAEMON_CLI_VERSION_FLOOR }

const daemonOs = implement(OpenlayerDaemonApiContract).$context<DaemonContext>()

export const daemonBase = daemonOs
	.use(async ({ context, next, errors }) => {
		const auth = context.auth
		if (!auth) throw errors.UNAUTHORIZED()
		if (auth.belowVersionFloor) throw errors.DAEMON_UPDATE_REQUIRED({ data: daemonUpdateRequiredData })

		return next({
			context: { auth, services: context.services },
		})
	})
	.use(async ({ context, next, path }) => {
		try {
			return await next({ context })
		} catch (error) {
			captureUnexpected(error, path)
			throw error
		}
	})
