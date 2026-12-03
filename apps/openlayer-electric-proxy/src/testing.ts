/**
 * Test-only helpers, exported as `@openlayer/openlayer-electric-proxy/testing`.
 * Not imported by production code (the build entry is `src/index.ts`).
 */
import { makeProxyRuntimeConfig } from './lib/effect/proxy-runtime-config.service'
import { type AppRuntime, createAppRuntime, makeAppLayer } from './lib/effect/runtime'

export type { AppRuntime } from './lib/effect/runtime'

/**
 * Build an AppRuntime for tests that authenticate via `testAuthContext`.
 *
 * Callers must `await runtime.dispose()` (or `void runtime.dispose()`) when
 * stopping the server to release pollers and metrics resources.
 */
export function createTestAppRuntime(options: { electricShapeUrl: string; durableStreamsOrigin: string }): AppRuntime {
	return createAppRuntime(makeAppLayer({ proxyRuntimeConfig: makeProxyRuntimeConfig(options) }))
}
