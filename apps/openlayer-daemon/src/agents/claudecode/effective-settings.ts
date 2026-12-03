import { Effect } from 'effect'

import { DaemonApi } from '@/effects/services/daemon-api/daemon-api.service'
import { commitAndPrTrackingCache } from '@/lib/commit-pr-tracking-settings'

export interface EffectiveSettings {
	experimentalSubagentsEnabled: boolean
	haikuResearchSubagentsEnabled: boolean
	linearEnabled: boolean
	commitTrackingEnabled: boolean
	prTrackingEnabled: boolean
}

export const DEFAULT_EFFECTIVE_SETTINGS: EffectiveSettings = {
	experimentalSubagentsEnabled: false,
	haikuResearchSubagentsEnabled: false,
	linearEnabled: false,
	commitTrackingEnabled: false,
	prTrackingEnabled: false,
}

// The settings response is the only way commit and PR tracking flags reach the daemon, so every fetch refreshes the
// collectors' cache, and a failed fetch fails closed to the defaults.
export const loadEffectiveSettings: Effect.Effect<EffectiveSettings, never, DaemonApi> = DaemonApi.use((api) =>
	api.getSettings({}),
).pipe(
	Effect.catch(() =>
		Effect.logWarning('Failed to fetch effective settings, using defaults').pipe(
			Effect.as(DEFAULT_EFFECTIVE_SETTINGS),
		),
	),
	Effect.tap((settings) => Effect.sync(() => commitAndPrTrackingCache.set(settings))),
)
