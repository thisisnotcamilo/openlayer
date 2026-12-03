import { describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { expect } from 'vitest'

import {
	InstanceSettingsSeed,
	InstanceSettingsSeedLive,
	InstanceSettingsSeedPersistence,
	InstanceSettingsSeedPersistenceError,
	type InstanceSettingsSeedPersistenceShape,
} from '../lib/seed'

const input = { databaseUrl: 'postgres://local-devstack' }

const makeLayer = (persistence: InstanceSettingsSeedPersistenceShape) =>
	InstanceSettingsSeedLive.pipe(Layer.provide(Layer.succeed(InstanceSettingsSeedPersistence, persistence)))

describe.skipIf(Boolean(process.env.CI))('InstanceSettingsSeed', () => {
	it.effect('updates the stack database through the persistence seam on every run', () => {
		const databaseUrls: string[] = []
		const persistence: InstanceSettingsSeedPersistenceShape = {
			update: ({ databaseUrl }) => Effect.sync(() => void databaseUrls.push(databaseUrl)),
		}

		return Effect.gen(function* () {
			const seed = yield* InstanceSettingsSeed
			yield* seed.seed(input)
			yield* seed.seed(input)
			expect(databaseUrls).toEqual([input.databaseUrl, input.databaseUrl])
		}).pipe(Effect.provide(makeLayer(persistence)))
	})

	it.effect('captures persistence failures before exposing the public seed error', () => {
		const persistenceError = new InstanceSettingsSeedPersistenceError({ reason: 'database unavailable' })
		const persistence: InstanceSettingsSeedPersistenceShape = {
			update: () => Effect.fail(persistenceError),
		}

		return Effect.gen(function* () {
			const seed = yield* InstanceSettingsSeed
			const error = yield* seed.seed(input).pipe(Effect.flip)
			expect(error).toMatchObject({ _tag: 'InstanceSettingsSeedError', reason: 'database unavailable' })
			expect(error.cause).toBe(persistenceError)
		}).pipe(Effect.provide(makeLayer(persistence)))
	})
})
