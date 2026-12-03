import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'

import {
	SyncApplyEnvironment,
	SyncApplyEnvironmentError,
	type SyncApplyEnvironmentShape,
} from '../environment/sync-apply-environment'
import { emptyRegistry, type StackRecord } from '../lib/registry'
import { applyStackSync } from '../sync/stack-sync-apply'
import type { StackPlan } from '../sync/stack-sync.types'

const stack = {
	id: 'apply-test',
	routes: { api: 'https://api.apply-test.localhost' },
} as unknown as StackRecord

const plan: StackPlan = {
	stackId: stack.id,
	repoRoot: '/tmp/apply-test',
	registryPath: '/tmp/apply-test-registry.json',
	desired: stack,
	actions: [
		{ type: 'persist-registry', change: { kind: 'create', oldValue: null, newValue: stack } },
		{ type: 'install-workspace-projection', change: { kind: 'create', oldValue: null, newValue: stack } },
		{ type: 'install-caddy-routes', change: { kind: 'create', oldValue: null, newValue: stack.routes } },
	],
}

describe.skipIf(Boolean(process.env.CI))('applyStackSync', () => {
	it.effect('applies Compose start before Postgres setup and records both actions', () => {
		const calls: string[] = []
		const environment: SyncApplyEnvironmentShape = {
			persistRegistry: () => Effect.succeed(emptyRegistry()),
			installWorkspaceProjection: () => Effect.void,
			installCaddyRoutes: () => Effect.void,
			startCompose: () => Effect.sync(() => void calls.push('compose')),
			setupPostgres: () => Effect.sync(() => void calls.push('postgres')),
			seedInstanceSettings: () => Effect.sync(() => void calls.push('seed')),
		}
		const composePlan: StackPlan = {
			...plan,
			actions: [
				{ type: 'start-compose', stack },
				{ type: 'setup-postgres', stack },
			],
		}

		return Effect.gen(function* () {
			const result = yield* applyStackSync(composePlan)
			expect(calls).toEqual(['compose', 'postgres'])
			expect(result.appliedActions).toBe(2)
		}).pipe(Effect.provideService(SyncApplyEnvironment, environment))
	})

	it.effect('interprets actions in order and hands the persisted registry to the Caddy routes', () => {
		const calls: string[] = []
		const environment: SyncApplyEnvironmentShape = {
			persistRegistry: ({ stack: persisted }) =>
				Effect.sync(() => {
					calls.push(`registry:${persisted.id}`)
					return { ...emptyRegistry(), stacks: { [persisted.id]: persisted } }
				}),
			installWorkspaceProjection: ({ stack: projected }) =>
				Effect.sync(() => void calls.push(`workspace:${projected.id}`)),
			installCaddyRoutes: ({ registry }) =>
				Effect.sync(() => void calls.push(`caddy:${Object.keys(registry.stacks).join(',')}`)),
			startCompose: () => Effect.sync(() => void calls.push('compose')),
			setupPostgres: () => Effect.sync(() => void calls.push('postgres')),
			seedInstanceSettings: () => Effect.sync(() => void calls.push('seed')),
		}

		return applyStackSync(plan).pipe(
			Effect.provideService(SyncApplyEnvironment, environment),
			Effect.tap((result) =>
				Effect.sync(() => {
					expect(result.stack).toBe(stack)
					expect(result.appliedActions).toBe(3)
					expect(calls).toEqual(['registry:apply-test', 'workspace:apply-test', 'caddy:apply-test'])
				}),
			),
		)
	})

	it.effect('stops at the first actuator failure', () => {
		const calls: string[] = []
		const environment: SyncApplyEnvironmentShape = {
			persistRegistry: () => Effect.sync(() => (calls.push('registry'), emptyRegistry())),
			installWorkspaceProjection: () =>
				Effect.fail(
					new SyncApplyEnvironmentError({ operation: 'install_workspace_projection', reason: 'disk full' }),
				),
			installCaddyRoutes: () => Effect.sync(() => void calls.push('caddy')),
			startCompose: () => Effect.sync(() => void calls.push('compose')),
			setupPostgres: () => Effect.sync(() => void calls.push('postgres')),
			seedInstanceSettings: () => Effect.sync(() => void calls.push('seed')),
		}

		return Effect.gen(function* () {
			const error = yield* applyStackSync(plan).pipe(Effect.flip)
			expect(error.action).toBe('install-workspace-projection')
			expect(error.actionIndex).toBe(1)
			expect(error.reason).toBe('disk full')
			expect(calls).toEqual(['registry'])
		}).pipe(Effect.provideService(SyncApplyEnvironment, environment))
	})

	it.effect('seeds after Compose setup and remains idempotent on repeat execution', () => {
		const calls: string[] = []
		const environment: SyncApplyEnvironmentShape = {
			persistRegistry: () => Effect.succeed(emptyRegistry()),
			installWorkspaceProjection: () => Effect.void,
			installCaddyRoutes: () => Effect.void,
			startCompose: () => Effect.sync(() => void calls.push('compose')),
			setupPostgres: () => Effect.sync(() => void calls.push('postgres')),
			seedInstanceSettings: (seeded) => Effect.sync(() => void calls.push(`seed ${seeded.id}`)),
		}
		const seedPlan: StackPlan = {
			...plan,
			actions: [
				{ type: 'start-compose', stack },
				{ type: 'setup-postgres', stack },
				{ type: 'seed-instance-settings' },
			],
		}

		return Effect.gen(function* () {
			yield* applyStackSync(seedPlan)
			yield* applyStackSync(seedPlan)
			const seed = `seed ${stack.id}`
			expect(calls).toEqual(['compose', 'postgres', seed, 'compose', 'postgres', seed])
		}).pipe(Effect.provideService(SyncApplyEnvironment, environment))
	})

	it.effect('narrows seed actuator failures and records the failed action', () => {
		const environment: SyncApplyEnvironmentShape = {
			persistRegistry: () => Effect.succeed(emptyRegistry()),
			installWorkspaceProjection: () => Effect.void,
			installCaddyRoutes: () => Effect.void,
			startCompose: () => Effect.void,
			setupPostgres: () => Effect.void,
			seedInstanceSettings: () =>
				Effect.fail(
					new SyncApplyEnvironmentError({
						operation: 'seed_instance_settings',
						reason: 'database rejected seed',
					}),
				),
		}
		const seedPlan: StackPlan = {
			...plan,
			actions: [{ type: 'seed-instance-settings' }],
		}

		return Effect.gen(function* () {
			const error = yield* applyStackSync(seedPlan).pipe(Effect.flip)
			expect(error.action).toBe('seed-instance-settings')
			expect(error.actionIndex).toBe(0)
			expect(error.reason).toBe('database rejected seed')
		}).pipe(Effect.provideService(SyncApplyEnvironment, environment))
	})
})
