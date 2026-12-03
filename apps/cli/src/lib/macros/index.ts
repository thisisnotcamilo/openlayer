import {
	BuildVersionMacro,
	ProdApiOriginMacro,
	ProdAppOriginMacro,
	ProdSyncOriginMacro,
} from './_macros-do-not-import' with { type: 'macro' }

export const BUILD_VERSION = BuildVersionMacro()

export interface EnvironmentConfig {
	apiOrigin: string
	syncOrigin: string
	appOrigin: string
}

export type EnvironmentName = 'prod' | 'local'

const LOCAL_CONFIG: EnvironmentConfig = {
	apiOrigin: 'http://localhost:8700',
	syncOrigin: 'http://localhost:8888',
	appOrigin: 'http://localhost:3000',
}

function bakedConfig(
	apiOrigin: string | undefined,
	syncOrigin: string | undefined,
	appOrigin: string | undefined,
): EnvironmentConfig | undefined {
	return apiOrigin && syncOrigin && appOrigin ? { apiOrigin, syncOrigin, appOrigin } : undefined
}

const ENV_CONFIGS: Record<EnvironmentName, EnvironmentConfig | undefined> = {
	local: LOCAL_CONFIG,
	prod: bakedConfig(ProdApiOriginMacro(), ProdSyncOriginMacro(), ProdAppOriginMacro()),
}

export function resolveEnvironmentConfigOrNull(env: EnvironmentName): EnvironmentConfig | undefined {
	const base = ENV_CONFIGS[env]
	if (!base) return undefined

	// Local development can target an alternate stack. The instance build keeps its baked origins
	// so a stale shell variable cannot point its API at another stack's links.
	if (env !== 'local') return base

	return {
		apiOrigin: process.env.OPENLAYER_API_ORIGIN ?? base.apiOrigin,
		syncOrigin: process.env.OPENLAYER_SYNC_ORIGIN ?? base.syncOrigin,
		appOrigin: process.env.OPENLAYER_APP_ORIGIN || base.appOrigin,
	}
}

export function resolveEnvironmentConfig(env: EnvironmentName): EnvironmentConfig {
	const config = resolveEnvironmentConfigOrNull(env)

	if (!config) {
		const prefix = env.toUpperCase()
		console.error(`The ${env} environment is not configured in this build.`)
		console.error(
			`Build the CLI with ${prefix}_API_ORIGIN, ${prefix}_SYNC_ORIGIN and ${prefix}_APP_ORIGIN set to this instance's origins.`,
		)
		process.exit(1)
	}

	return config
}
