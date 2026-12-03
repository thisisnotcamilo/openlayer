import { Option, Schema } from 'effect'

import { logger } from '@/lib/logger'

const BuildType = Schema.Literals(['local', 'prod'])

logger.info(
	'BUILD TYPE:',
	import.meta.env.VITE_PUBLIC_BUILD_TYPE ?? '(Falling back to local due to missing VITE_PUBLIC_BUILD_TYPE',
)

const configuredBuildType = import.meta.env.VITE_PUBLIC_BUILD_TYPE || 'local'
const buildType = Option.getOrUndefined(Schema.decodeUnknownOption(BuildType)(configuredBuildType)) ?? 'local'

export const buildConfig = {
	type: buildType,

	version: import.meta.env.VITE_PUBLIC_BUILD_VERSION ?? 'dev',

	daemonVersion: import.meta.env.VITE_PUBLIC_DAEMON_VERSION ?? 'dev',

	devstackId: import.meta.env.VITE_PUBLIC_DEVSTACK_ID || null,
}

/**
 * Capped at the CLI release this app shipped with. `'dev'` or empty means the
 * build carried no daemon version, which callers render as an unknown state.
 */
export const targetDaemonVersion: string | null =
	buildConfig.daemonVersion && buildConfig.daemonVersion !== 'dev' ? buildConfig.daemonVersion : null

// A self-hosted install has a single production build, so only development builds carry a marker.
export function buildDisplayLabel(
	config: Pick<typeof buildConfig, 'type' | 'devstackId'> = buildConfig,
): string | null {
	if (config.devstackId) return `devstk-${config.devstackId}`
	return config.type === 'local' ? 'Local' : null
}
