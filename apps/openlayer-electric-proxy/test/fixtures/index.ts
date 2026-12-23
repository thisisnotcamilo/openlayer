/**
 * Test Fixtures Index
 *
 * Re-exports shared test fixtures from @openlayer/test-fixtures, with a
 * pre-bound `createElectricTestContext` that injects the proxy's createApp.
 *
 * Usage:
 * ```ts
 * import {
 *   createElectricTestContext,
 *   createTestUser,
 *   waitForItem,
 * } from './fixtures'
 * ```
 */

// Collection type exports

// Re-export everything from the shared package EXCEPT createElectricTestContext
// (we override it below with a pre-bound version)
export {
	// Collection factories & types

	// Collection assertions

	// Test context types & helpers

	createTestUser,
	type ElectricTestContext,
	type ProxyServer,
	waitFor,
	waitForItem,
	waitForItemRemoved,
} from '@openlayer/test-fixtures'

import { serve } from '@hono/node-server'
import {
	createElectricTestContext as _createElectricTestContext,
	type SimpleAuthContext,
} from '@openlayer/test-fixtures'

import { makeProxyRuntimeConfig } from '../../src/lib/effect/proxy-runtime-config.service'
import { createAppRuntime, makeAppLayer } from '../../src/lib/effect/runtime'
import { createApp } from '../../src/server'
import { requireExternalTestServices } from '../utils/external-test-services'

await requireExternalTestServices()

/**
 * Pre-bound createElectricTestContext that injects the electric proxy's
 * createApp so existing tests don't need to pass it.
 */
export function createElectricTestContext(opts?: { resetDatabase?: boolean }) {
	return _createElectricTestContext({
		serviceMode: 'external',
		resetDatabase: opts?.resetDatabase ?? true,
		createProxyApp: (config) => {
			const effectRuntime = createAppRuntime(
				makeAppLayer({
					proxyRuntimeConfig: makeProxyRuntimeConfig({
						electricShapeUrl: config.electricShapeUrl,
						durableStreamsOrigin: 'http://127.0.0.1:1',
					}),
				}),
			)
			const app = createApp({
				electricShapeUrl: config.electricShapeUrl,
				durableStreamsOrigin: 'http://127.0.0.1:1',
				electricSecret: config.electricSecret,
				effectRuntime,
				testAuthContext: config.testAuthContext as SimpleAuthContext,
				db: config.db as any,
			})
			const server = serve({ fetch: app.fetch, port: 0 })
			const address = server.address()
			if (!address || typeof address === 'string') {
				throw new Error('Expected test proxy server to listen on a TCP port')
			}
			return {
				port: address.port,
				stop: async () => {
					await new Promise<void>((resolve, reject) => {
						server.close((error) => (error ? reject(error) : resolve()))
						// fetch opens spare sockets, and close() otherwise waits about 4 s for each to time out.
						if ('closeAllConnections' in server) server.closeAllConnections()
					})
					await effectRuntime.dispose()
				},
			}
		},
	})
}

/** Reads a shape from its first offset until Electric reports it up to date, and returns the rows. */
export async function readShape(server: { port: number }, path: string): Promise<Record<string, unknown>[]> {
	const rows = new Map<string, Record<string, unknown>>()
	let query = 'offset=-1'
	for (let page = 0; page < 20; page++) {
		const response = await fetch(`http://127.0.0.1:${server.port}${path}?${query}`)
		if (response.status !== 200) throw new Error(`${path} returned ${response.status}: ${await response.text()}`)
		const messages = (await response.json()) as {
			key?: string
			value?: Record<string, unknown>
			headers: { operation?: string; control?: string }
		}[]
		for (const message of messages) {
			if (message.key && message.value && message.headers.operation !== 'delete')
				rows.set(message.key, message.value)
		}
		if (messages.some((message) => message.headers.control === 'up-to-date')) return [...rows.values()]
		query = `offset=${response.headers.get('electric-offset')}&handle=${response.headers.get('electric-handle')}`
	}
	throw new Error(`${path} never reached up-to-date`)
}
