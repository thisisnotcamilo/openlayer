import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'

import { AvailablePortsProbe } from '../environment/available-ports-probe'
import { ComposeRuntimeProbe } from '../environment/compose-runtime-probe'
import { SyncPlanningEnvironment, SyncPlanningEnvironmentLive } from '../environment/sync-planning-environment'
import { STACK_PORT_NAMES, type StackPorts } from '../lib/ports'
import type { DevstackRegistry, StackRecord } from '../lib/registry'

const ports = Object.fromEntries(STACK_PORT_NAMES.map((name, index) => [name, 40_000 + index])) as StackPorts

describe.skipIf(Boolean(process.env.CI))('SyncPlanningEnvironment', () => {
	it.effect(
		'keeps the ports of every other stack, including Redis ports from older records, out of allocation',
		() => {
			// Given another stack registered by an older devstack that still runs Redis on its own ports
			const older = {
				id: 'older',
				ports: { ...ports, rivetEngine: 41_000 },
				redis: { port: 41_001, volume: 'older-redis', url: 'redis://127.0.0.1:41001' },
				testServices: { redis: { port: 41_002, volume: 'older-test-redis', url: 'redis://127.0.0.1:41002' } },
			} as unknown as StackRecord
			const registry: DevstackRegistry = { version: 1, stacks: { older } }
			const excluded: number[] = []
			const layer = SyncPlanningEnvironmentLive.pipe(
				Layer.provide(
					Layer.merge(
						Layer.succeed(AvailablePortsProbe, {
							allocate: ({ excludedPorts }) =>
								Effect.sync(() => (excluded.push(...excludedPorts), { ports })),
						}),
						Layer.succeed(ComposeRuntimeProbe, { isRunning: () => Effect.succeed(false) }),
					),
				),
			)
			return Effect.gen(function* () {
				// When a new stack allocates its ports
				yield* (yield* SyncPlanningEnvironment).allocate(registry, 'newer')
				// Then none of the older stack's ports are offered
				expect(excluded).toEqual(expect.arrayContaining([...Object.values(ports), 41_000, 41_001, 41_002]))
			}).pipe(Effect.provide(layer))
		},
	)
})
