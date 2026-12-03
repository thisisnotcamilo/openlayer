import * as BunFileSystem from '@effect/platform-bun/BunFileSystem'
import { Effect, Layer, ManagedRuntime } from 'effect'

import { logger } from '@/logger'

import { ConfiguredRepoTelemetry, GitRootResolverLive } from './load-configured-repo-context'
import { ConfiguredRepoContextLive } from './service'

export const LoggedConfiguredRepoTelemetryLive = Layer.succeed(ConfiguredRepoTelemetry, {
	info: (observation) =>
		Effect.sync(() => {
			logger.info({ discovery: 'configured-repos', ...observation }, 'Configured repo discovery')
		}),
	capture: (_warning, context) =>
		Effect.sync(() => {
			logger.error(
				{ discovery: 'configured-repos', outcome: 'error', ...context },
				'Configured repo discovery failed',
			)
		}),
})

export const ConfiguredRepoContextRuntimeLive = ConfiguredRepoContextLive.pipe(
	Layer.provide(Layer.mergeAll(GitRootResolverLive, LoggedConfiguredRepoTelemetryLive)),
)

export const configuredRepoContextRuntime = ManagedRuntime.make(
	ConfiguredRepoContextRuntimeLive.pipe(Layer.provide(BunFileSystem.layer)),
)
