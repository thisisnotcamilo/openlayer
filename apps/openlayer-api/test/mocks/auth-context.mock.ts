import type { AuthContext } from '../../src/auth/context'
import type { ApiContext, DaemonAuthContext, DaemonContext, Services } from '../../src/orpc/base'
import {
	createDefaultTestEffectRuntime,
	createRuntimeWithTestPostgresLayer,
} from '../utils/effect-procedure-test-runtime'
import { createMockLinearService } from './linear-service.mock'
import { createMockS3Service } from './s3-service.mock'

/**
 * The single source of truth for default service mocks used by `call()`-based tests.
 *
 * Every context factory (`createMockApiContext`, `createMockDaemonContext`) layers
 * on top of this function, so adding a new service to `Services` only requires a
 * default here. Overrides shallow-merge on top; pass only the services a test customizes.
 */
function createMockServices(overrides?: Partial<Services>): Services {
	const effectRuntime =
		overrides?.effectRuntime ??
		(overrides?.db ? createRuntimeWithTestPostgresLayer(overrides.db) : createDefaultTestEffectRuntime())
	return {
		s3: createMockS3Service(),
		linear: createMockLinearService(),
		db: {} as Services['db'],
		effectRuntime,
		...overrides,
	}
}

/**
 * Create a mock API auth context (for apiBase routes)
 *
 * @example
 * ```ts
 * const auth = createMockApiAuth({ userId: 'user-123' })
 * // or with all defaults
 * const auth = createMockApiAuth()
 * ```
 */
export function createMockApiAuth(overrides?: Partial<AuthContext>): AuthContext {
	return {
		userId: 'test-user-id',
		role: 'member',
		via: 'session',
		credentialId: 'test-credential-id',
		...overrides,
	}
}

/**
 * Create a mock daemon auth context (for daemonBase routes)
 *
 * @example
 * ```ts
 * const auth = createMockDaemonAuth({ hostId: 'host-abc' })
 * // or with all defaults
 * const auth = createMockDaemonAuth()
 * ```
 */
export function createMockDaemonAuth(overrides?: Partial<DaemonAuthContext>): DaemonAuthContext {
	return {
		userId: 'test-user-id',
		hostId: 'test-host-id',
		belowVersionFloor: false,
		...overrides,
	}
}

/**
 * Create a full mock API context (auth + services) for use with call()
 *
 * @example
 * ```ts
 * import { call } from '@orpc/server'
 *
 * const ctx = createMockApiContext({
 *   auth: { userId: 'user-123' },
 *   services: { db: myMockDb }
 * })
 * const result = await call(procedure, input, { context: ctx })
 * ```
 */
export function createMockApiContext(overrides?: {
	auth?: Partial<AuthContext> | null
	services?: Partial<Services>
}): ApiContext {
	return {
		auth: overrides?.auth === null ? null : createMockApiAuth(overrides?.auth),
		services: createMockServices(overrides?.services),
	}
}

/**
 * Create a full mock daemon context (auth + services) for use with call()
 *
 * @example
 * ```ts
 * import { call } from '@orpc/server'
 *
 * const ctx = createMockDaemonContext({
 *   auth: { hostId: 'host-abc' },
 *   services: { db: myMockDb }
 * })
 * const result = await call(daemonProcedure, input, { context: ctx })
 * ```
 */
export function createMockDaemonContext(overrides?: {
	auth?: Partial<DaemonAuthContext> | null
	services?: Partial<Services>
}): DaemonContext {
	return {
		auth: overrides?.auth === null ? null : createMockDaemonAuth(overrides?.auth),
		services: createMockServices(overrides?.services),
	}
}
