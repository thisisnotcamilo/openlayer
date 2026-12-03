import { describe, expect, it } from 'vitest'

import { STACK_PORT_NAMES, type StackPorts } from '../lib/ports'
import { emptyRegistry, type DevstackRegistry } from '../lib/registry'
import { formatStackPlan } from '../sync/format-stack-plan'
import { planStackSync, StackPlanningError } from '../sync/stack-sync-plan'
import type { StackAllocations, StackObservation, SyncIntent } from '../sync/stack-sync.types'

const intent = (overrides: Partial<SyncIntent> = {}): SyncIntent => ({
	stackId: 'feature/one',
	repoRoot: '/repo/one',
	registryPath: '/registry.json',
	compose: false,
	seed: false,
	...overrides,
})

const allocations = (): StackAllocations => ({
	ports: Object.fromEntries(STACK_PORT_NAMES.map((name, index) => [name, 10_000 + index])) as StackPorts,
})

const observe = (overrides: Partial<StackObservation> = {}): StackObservation => ({
	registry: emptyRegistry(),
	workspaceStack: null,
	allocations: allocations(),
	composeRunning: false,
	...overrides,
})
const inputs = { now: '2026-07-12T00:00:00.000Z', nativeIconIndex: 3, colorIndex: 0 }

describe.skipIf(Boolean(process.env.CI))('planStackSync', () => {
	it('plans a first sync in domain execution order', () => {
		const plan = planStackSync(intent(), observe(), inputs)
		expect(plan.desired.nativeIcon).toBe('icons/devstack/icon-3.png')
		expect(plan.desired.tabColor).toBe('#d0679d')
		expect(plan.actions.map((action) => action.type)).toEqual([
			'persist-registry',
			'install-workspace-projection',
			'install-caddy-routes',
		])
	})

	it('preserves values and converges to a repeat no-op', () => {
		const first = planStackSync(intent(), observe(), inputs)
		const registry: DevstackRegistry = { version: 1, stacks: { [first.stackId]: first.desired } }
		const repeat = planStackSync(
			intent(),
			observe({ registry, workspaceStack: first.desired, allocations: null }),
			{ now: '2027-01-01T00:00:00.000Z', nativeIconIndex: 6, colorIndex: 4 },
		)
		expect(first.desired.nativeIcon).toBe('icons/devstack/icon-3.png')
		expect(repeat.desired.nativeIcon).toBe(first.desired.nativeIcon)
		expect(repeat.desired).toBe(first.desired)
		expect(repeat.actions).toEqual([])
	})

	it('allocates an unused Poimandres color to each new stack', () => {
		const first = planStackSync(intent(), observe(), inputs)
		const registry: DevstackRegistry = { version: 1, stacks: { [first.stackId]: first.desired } }
		const second = planStackSync(
			intent({ stackId: 'feature/two', repoRoot: '/repo/two' }),
			observe({ registry }),
			inputs,
		)
		expect(second.desired.tabColor).toBe('#5de4c7')
	})

	it('plans only a changed workspace projection when registry state is current', () => {
		const first = planStackSync(intent(), observe(), inputs)
		const registry: DevstackRegistry = { version: 1, stacks: { [first.stackId]: first.desired } }
		const stale = { ...first.desired, nativeIcon: 'icons/devstack/icon-1.png' }
		const plan = planStackSync(intent(), observe({ registry, workspaceStack: stale, allocations: null }), inputs)
		expect(plan.actions.map((action) => action.type)).toEqual(['install-workspace-projection'])
		expect(formatStackPlan(plan)).toContain('update (nativeIcon)')
	})

	it.each([
		[{ compose: true }, ['start-compose', 'setup-postgres']],
		[{ seed: true }, ['seed-instance-settings']],
		[{ compose: true, seed: true }, ['start-compose', 'setup-postgres', 'seed-instance-settings']],
	] as const)('adds optional actions for %o', (options, suffix) => {
		const plan = planStackSync(intent(options), observe(), inputs)
		expect(plan.actions.map((action) => action.type).slice(-suffix.length)).toEqual(suffix)
	})

	it('does not restart Compose services that are already running', () => {
		const plan = planStackSync(intent({ compose: true }), observe({ composeRunning: true }), inputs)
		expect(plan.actions.map((action) => action.type)).not.toContain('start-compose')
		expect(plan.actions.at(-1)?.type).toBe('setup-postgres')
	})

	it('preserves existing allocations without fresh allocation input', () => {
		const first = planStackSync(intent(), observe(), inputs)
		const registry: DevstackRegistry = { version: 1, stacks: { [first.stackId]: first.desired } }
		const plan = planStackSync(
			intent(),
			observe({ registry, workspaceStack: first.desired, allocations: null }),
			inputs,
		)
		expect(plan.desired.ports).toBe(first.desired.ports)
	})

	it('gives a stack registered before Zitadel its ports, route and secrets without moving its other ports', () => {
		// Given a record written before the Zitadel ports and manifest existed
		const first = planStackSync(intent(), observe(), inputs)
		const { zitadelApi: _api, zitadelLogin: _login, ...olderPorts } = first.desired.ports
		const { zitadel: _zitadel, ...olderRecord } = first.desired
		const older = { ...olderRecord, ports: olderPorts as StackPorts }
		const registry: DevstackRegistry = { version: 1, stacks: { [first.stackId]: older } }
		// When it syncs with a fresh allocation that offers its own ui and api ports for Zitadel
		const base = allocations()
		const fresh = {
			...base,
			ports: { ...base.ports, ui: 30_000, api: 30_001, zitadelApi: olderPorts.ui, zitadelLogin: olderPorts.api },
		}
		const plan = planStackSync(intent(), observe({ registry, workspaceStack: older, allocations: fresh }), inputs)
		// Then every earlier port stays, the new ones avoid them, and Zitadel gains a route and secrets
		expect(plan.desired.ports).toMatchObject(olderPorts)
		const taken = new Set(Object.values(olderPorts))
		expect(taken.has(plan.desired.ports.zitadelApi)).toBe(false)
		expect(taken.has(plan.desired.ports.zitadelLogin)).toBe(false)
		expect(plan.desired.ports.zitadelApi).not.toBe(plan.desired.ports.zitadelLogin)
		expect(plan.desired.routes.auth).toBe('https://auth.feature-one.localhost')
		expect(plan.desired.zitadel?.masterkey).toHaveLength(32)
		expect(plan.actions.map((action) => action.type)).toContain('persist-registry')
		expect(() =>
			planStackSync(intent(), observe({ registry, workspaceStack: older, allocations: null }), inputs),
		).toThrow('No available allocation')
	})

	it('rejects ownership conflicts', () => {
		const first = planStackSync(intent(), observe(), inputs)
		const registry: DevstackRegistry = {
			version: 1,
			stacks: { [first.stackId]: { ...first.desired, worktreePath: '/other' } },
		}
		expect(() => planStackSync(intent(), observe({ registry }), inputs)).toThrow(StackPlanningError)
	})

	it('rejects missing or duplicate allocation input', () => {
		expect(() => planStackSync(intent(), observe({ allocations: null }), inputs)).toThrow('No available allocation')
		const base = allocations()
		const duplicate = { ports: { ...base.ports, api: base.ports.ui } }
		expect(() => planStackSync(intent(), observe({ allocations: duplicate }), inputs)).toThrow('duplicate ports')
	})

	it('migrates a record written before Redis and the Rivet engine were removed without moving its live ports', () => {
		// Given a registered record that still carries Redis manifests and Rivet engine ports
		const first = planStackSync(intent(), observe(), inputs)
		const legacy = {
			...first.desired,
			ports: { ...first.desired.ports, rivetEngine: 20_001, testRivetEngine: 20_002 },
			rivet: { ...first.desired.rivet, enginePort: 20_001 },
			redis: { port: 20_003, volume: 'legacy-redis', url: 'redis://127.0.0.1:20003' },
			testServices: {
				...first.desired.testServices,
				rivetEnginePort: 20_002,
				redis: { port: 20_004, volume: 'legacy-test-redis', url: 'redis://127.0.0.1:20004' },
			},
		} as unknown as typeof first.desired
		const registry: DevstackRegistry = { version: 1, stacks: { [first.stackId]: legacy } }
		// When it syncs without fresh allocation input
		const plan = planStackSync(intent(), observe({ registry, workspaceStack: legacy, allocations: null }), inputs)
		// Then it drops the retired fields and keeps every live port, so it equals a record created today
		expect(plan.desired).toEqual({ ...first.desired, updatedAt: plan.desired.updatedAt })
		expect(plan.actions.map((action) => action.type)).toContain('persist-registry')
	})
})
