import { implementEffect } from '@humanlayer/effect-orpc'
import { OpenlayerApiContract, OpenlayerDaemonApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import { ORPCError } from '@orpc/contract'
import { Effect } from 'effect'

import type { AuthContext } from '../auth/context'
import { appRuntime } from '../effects/app-runtime'
import { sharesMetricsWithMembers } from '../effects/services/metrics/metrics-audience'
import {
	type DaemonAuthContext,
	daemonUpdateRequiredData,
	isExpectedClientError,
	isOrganizationAdmin,
	type Services,
} from './base'

const runLog = (effect: Effect.Effect<void>) => Effect.runSync(effect)

function getErrorString(error: unknown): string {
	try {
		return String(error)
	} catch {
		return '[unable to stringify error]'
	}
}

function getErrorName(error: unknown): string | undefined {
	return typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string'
		? error.name
		: undefined
}

function getErrorMessage(error: unknown): string | undefined {
	return typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string'
		? error.message
		: undefined
}

function getErrorStack(error: unknown): string | undefined {
	return typeof error === 'object' && error !== null && 'stack' in error && typeof error.stack === 'string'
		? error.stack
		: undefined
}

function getEffectCausePretty(error: unknown): string | undefined {
	if (typeof error !== 'object' || error === null || !('effectCausePretty' in error)) return undefined
	return typeof error.effectCausePretty === 'string' ? error.effectCausePretty : undefined
}

function logEffectOrpcError(error: unknown, path: readonly string[] | undefined): void {
	const procedureName = path?.join('.') ?? 'unknown'
	if (error instanceof ORPCError) {
		const cause = error.cause
		runLog(
			Effect.logError('Effect oRPC procedure failed', error).pipe(
				Effect.annotateLogs({
					code: error.code,
					defined: error.defined,
					cause,
					causeName: getErrorName(cause),
					causeMessage: getErrorMessage(cause),
					causeString: cause === undefined ? undefined : getErrorString(cause),
					causeStack: getErrorStack(cause),
					data: error.data,
					effectCausePretty: getEffectCausePretty(error),
					procedureName,
				}),
			),
		)
		return
	}

	runLog(
		Effect.logError('Effect oRPC procedure failed unexpectedly', error).pipe(
			Effect.annotateLogs({ procedureName }),
		),
	)
}

export function tapUnexpectedFailure<A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
	return Effect.tapError(self, (error) => (isExpectedClientError(error) ? Effect.void : Effect.logError(error)))
}

type EffectApiContext = {
	auth: AuthContext | null
	headers?: Headers | Record<string, string | undefined>
	requestIp?: string
	resHeaders?: Headers
}

const effectImplementer = implementEffect(OpenlayerApiContract, appRuntime).$context<EffectApiContext>()

const authenticated = effectImplementer.middleware(async ({ context, next, errors }) => {
	if (!context.auth) throw errors.UNAUTHORIZED()
	return next({ context: { requestId: context.requestIp, headers: context.headers, auth: context.auth } })
})

export const effectOrpcBase = effectImplementer
	.use(authenticated)
	.annotateSpan(({ context, path }) => ({
		operation: path.join('.'),
		route_group: path[0],
		auth_type: 'user',
		user_id: context.auth.userId,
	}))
	.use(async ({ context, next, path }) => {
		try {
			return await next({ context })
		} catch (error) {
			logEffectOrpcError(error, path)
			throw error
		}
	})

export const effectOrpcBasePublic = effectImplementer
	.annotateSpan(({ context, path }) => ({
		operation: path.join('.'),
		route_group: path[0],
		auth_type: context.auth ? 'user' : 'anonymous',
		user_id: context.auth?.userId,
	}))
	.use(async ({ context, next, path }) => {
		try {
			return await next({ context })
		} catch (error) {
			logEffectOrpcError(error, path)
			throw error
		}
	})

export const effectOrpcBaseForOrganizationAdmin = effectImplementer
	.use(authenticated)
	.use(async ({ context, next, errors }) => {
		if (!isOrganizationAdmin(context.auth)) {
			throw errors.FORBIDDEN()
		}
		return next({ context })
	})
	.annotateSpan(({ context, path }) => ({
		operation: path.join('.'),
		route_group: path[0],
		auth_type: 'user',
		user_id: context.auth.userId,
	}))
	.use(async ({ context, next, path }) => {
		try {
			return await next({ context })
		} catch (error) {
			logEffectOrpcError(error, path)
			throw error
		}
	})

/**
 * Native middleware, not an Effect one: the implementer exposes the Effect `.use(function* …)`
 * overload only on a contract leaf, so a router-level base can take native middleware only.
 */
const advancedMetricsRequired = effectImplementer.middleware<{ auth: AuthContext; services: Services }, unknown>(
	async ({ context, next, errors }) => {
		const metricsContext = context as { auth: AuthContext; services: Services }
		const shares = await sharesMetricsWithMembers(metricsContext.services.effectRuntime, {
			isAdmin: isOrganizationAdmin(metricsContext.auth),
		})
		if (!shares) {
			throw errors.FORBIDDEN()
		}
		return next({ context: metricsContext })
	},
)

export const effectOrpcBaseForAdvancedMetrics = effectOrpcBase.use(advancedMetricsRequired)

export const classicServicesEffectMiddleware = effectImplementer.middleware<
	{ auth: AuthContext; services: Services },
	unknown
>(async ({ context, next }) => next({ context: context as { auth: AuthContext; services: Services } }))

type EffectDaemonContext = {
	auth: DaemonAuthContext | null
	headers?: Headers | Record<string, string | undefined>
	requestIp?: string
}

const effectDaemonImplementer = implementEffect(OpenlayerDaemonApiContract, appRuntime).$context<EffectDaemonContext>()

// The heartbeat records the version the app shows and carries update requests, so a daemon below
// the floor must still reach it to be told to update.
export const effectOrpcDaemonBaseOpenBelowVersionFloor = effectDaemonImplementer
	.use(async ({ context, next, errors }) => {
		if (!context.auth) throw errors.UNAUTHORIZED()
		return next({ context: { auth: context.auth, headers: context.headers, requestId: context.requestIp } })
	})
	.annotateSpan(({ context, path }) => ({
		operation: path.join('.'),
		route_group: path[0],
		auth_type: 'daemon',
		user_id: context.auth?.userId,
		host_id: context.auth?.hostId,
	}))
	.use(async ({ context, next, path }) => {
		try {
			return await next({ context })
		} catch (error) {
			logEffectOrpcError(error, path)
			throw error
		}
	})

export const effectOrpcDaemonBase = effectOrpcDaemonBaseOpenBelowVersionFloor.use(async ({ context, next, errors }) => {
	if (context.auth.belowVersionFloor) throw errors.DAEMON_UPDATE_REQUIRED({ data: daemonUpdateRequiredData })
	return next()
})
