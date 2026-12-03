import { Effect } from 'effect'
import { afterEach, describe, expect, test } from 'vitest'

import { DEFAULT_EFFECTIVE_SETTINGS, loadEffectiveSettings } from '@/agents/claudecode/effective-settings'
import { DaemonSettingsGetError } from '@/effects/services/daemon-api/daemon-api.errors'
import { DaemonApi } from '@/effects/services/daemon-api/daemon-api.service'
import { commitAndPrTrackingCache } from '@/lib/commit-pr-tracking-settings'

import { makeMockDaemonApi } from '../../../mocks/daemon-api.mock'

const trackingEnabled = {
	...DEFAULT_EFFECTIVE_SETTINGS,
	claudeCodeEffectRuntimeEnabled: false,
	commitTrackingEnabled: true,
	prTrackingEnabled: true,
}

const load = (getSettings: (typeof DaemonApi)['Service']['getSettings']) =>
	Effect.runPromise(loadEffectiveSettings.pipe(Effect.provideService(DaemonApi, makeMockDaemonApi({ getSettings }))))

describe('loadEffectiveSettings', () => {
	afterEach(() => commitAndPrTrackingCache.set({ commitTrackingEnabled: false, prTrackingEnabled: false }))

	test('a successful fetch turns on the commit and PR tracking the org enabled', async () => {
		// Given the API reports commit and PR tracking enabled
		// When the daemon loads effective settings
		const settings = await load(() => Effect.succeed(trackingEnabled))

		// Then the settings are returned and both collectors are enabled
		expect(settings).toEqual(trackingEnabled)
		expect(commitAndPrTrackingCache.commitTrackingEnabled()).toBe(true)
		expect(commitAndPrTrackingCache.prTrackingEnabled()).toBe(true)
	})

	test('a failed fetch falls back to defaults and turns collectors off', async () => {
		// Given a previous fetch enabled tracking
		await load(() => Effect.succeed(trackingEnabled))

		// When the next fetch fails
		const settings = await load(() => Effect.fail(new DaemonSettingsGetError({ cause: new Error('offline') })))

		// Then the defaults are returned and the collectors fail closed
		expect(settings).toEqual(DEFAULT_EFFECTIVE_SETTINGS)
		expect(commitAndPrTrackingCache.commitTrackingEnabled()).toBe(false)
		expect(commitAndPrTrackingCache.prTrackingEnabled()).toBe(false)
	})
})
