import { signedInApiClient } from '../auth'
import type { EnvironmentName } from '../lib/macros'
import { resolveEnvironmentConfig } from '../lib/macros'
import type { ApiORPCClient } from '../orpc/client'

export function createLazyClient(getEnv: () => EnvironmentName): () => Promise<ApiORPCClient> {
	let cachedClient: ApiORPCClient | null = null

	return async () => {
		if (cachedClient) return cachedClient

		try {
			const envName = getEnv()
			cachedClient = await signedInApiClient(envName, resolveEnvironmentConfig(envName).apiOrigin)
			return cachedClient
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			console.error(`Authentication failed: ${message}`)
			process.exit(1)
		}
	}
}
