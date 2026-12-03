// Collections sync through the v2 proxy routes unless they pin a newer one (e.g. /v3/hosts).
export type SyncRouteVersion = 2 | 3

export const DEFAULT_BACKOFF_OPTIONS = {
	initialDelay: 500,
	maxDelay: 10_000,
	multiplier: 1.3,
	maxRetries: Infinity,
} as const

export class AccessTokenUnavailableError extends Error {
	constructor(message?: string, options?: ErrorOptions) {
		super(message ?? 'Access token unavailable', options)
		this.name = 'AccessTokenUnavailableError'
	}
}

/**
 * Builds the Electric SQL sync URL for a given route path and sync version.
 *
 * @param syncOrigin - The base URL of the Electric sync server
 * @param syncVersion - The sync route version (2 or 3)
 * @param routePath - The route path (e.g., '/sessions', '/tasks')
 * @returns The full URL for the Electric sync endpoint
 */
export function buildElectricSyncUrl(syncOrigin: string, syncVersion: SyncRouteVersion, routePath: string): string {
	const url = new URL(`${syncOrigin}/v${syncVersion}${routePath}`)
	return url.toString()
}
