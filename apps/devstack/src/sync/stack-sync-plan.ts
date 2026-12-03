import { Data } from 'effect'

import {
	createApiManifest,
	createRivetManifest,
	createElectricManifest,
	createMinioManifest,
	createPostgresManifest,
	createTestServicesManifest,
	createZitadelManifest,
} from '../lib/manifest'
import { STACK_PORT_NAMES, type StackPorts } from '../lib/ports'
import type { StackRecord } from '../lib/registry'
import { createStackRoutes } from '../lib/routes'
import { allocateStackColor } from '../lib/stack-colors'
import { createStackIdentity, type StackIdentity } from '../lib/stack-id'
import type { Change, PlanningInputs, StackAction, StackObservation, StackPlan, SyncIntent } from './stack-sync.types'

/** The concrete port assignments a {@link StackRecord} is projected from. */
export type StackRecordAllocation = {
	readonly ports: StackPorts
}

/**
 * Project a {@link StackRecord} from a resolved set of ports/subnets, carrying every non-port
 * datum (secrets, volumes, createdAt) forward from `existing`. Both `sync` (which prefers
 * the ports already on the record) and `reallocate` (which forces a fresh set) build records here
 * so the two paths can never drift in how a record is shaped.
 */
export function projectStackRecord(params: {
	readonly identity: StackIdentity
	readonly existing: StackRecord | null
	readonly worktreePath: string
	readonly allocation: StackRecordAllocation
	readonly now: string
	readonly nativeIconIndex: number
	readonly tabColor: string
}): StackRecord {
	const { identity, existing, worktreePath, allocation, now, nativeIconIndex, tabColor } = params
	const { ports } = allocation
	const routes = createStackRoutes(identity.id)
	return {
		id: identity.id,
		displayName: identity.displayName,
		worktreePath,
		composeProject: identity.dockerName,
		tauriSuffix: identity.tauriSuffix,
		nativeIcon: existing?.nativeIcon ?? `icons/devstack/icon-${nativeIconIndex}.png`,
		tabColor,
		ports,
		routes,
		createdAt: existing?.createdAt ?? now,
		updatedAt: now,
		postgres: createPostgresManifest({
			composeProject: identity.dockerName,
			postgresPort: ports.postgres,
			postgresPassword: existing?.postgres.postgresPassword,
			postgresVolume: existing?.postgres.postgresVolume ?? `openlayer-${identity.id}-postgres`,
		}),
		api: createApiManifest(ports.api, routes.api),
		electric: createElectricManifest({
			stackId: identity.id,
			electricPort: ports.electric,
			electricProxyPort: ports.electricProxy,
			electricSecret: existing?.electric.electricSecret,
		}),
		rivet: createRivetManifest({
			composeProject: identity.dockerName,
			servicesPort: ports.rivetServices,
		}),
		minio: createMinioManifest({
			composeProject: identity.dockerName,
			apiPort: ports.minioApi,
			consolePort: ports.minioConsole,
			volume: existing?.minio?.volume,
			bucket: existing?.minio?.bucket,
			accessKeyId: existing?.minio?.accessKeyId,
			secretAccessKey: existing?.minio?.secretAccessKey,
		}),
		testServices: createTestServicesManifest({
			stackId: identity.id,
			composeProject: identity.dockerName,
			postgresPort: ports.testPostgres,
			electricPort: ports.testElectric,
			rivetServicesPort: ports.testRivetServices,
			existing: existing?.testServices,
		}),
		zitadel: createZitadelManifest(existing?.zitadel),
	}
}

export class StackPlanningError extends Data.TaggedError('StackPlanningError')<{ readonly reason: string }> {
	override get message(): string {
		return this.reason
	}
}

const equal = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)

function change<T>(oldValue: T | null, newValue: T): Change<T> | null {
	if (oldValue === null) return { kind: 'create', oldValue: null, newValue }
	if (!equal(oldValue, newValue)) return { kind: 'update', oldValue, newValue }
	return null
}

function assertAllocationsAvailable(observation: StackObservation): NonNullable<StackObservation['allocations']> {
	const allocations = observation.allocations
	if (!allocations) throw new StackPlanningError({ reason: 'No available allocation input was provided' })
	const ports = Object.values(allocations.ports)
	if (new Set(ports).size !== ports.length)
		throw new StackPlanningError({ reason: 'Allocation input contains duplicate ports' })
	return allocations
}

/** Port names a registered stack has no port for yet, because they were added after it was created. */
export function missingPortNames(ports: Partial<StackPorts>): ReadonlyArray<keyof StackPorts> {
	return STACK_PORT_NAMES.filter((name) => ports[name] === undefined)
}

/**
 * Resolve the concrete ports a stack projects from. Fresh allocations are required for new stacks
 * and for stacks registered before a port name existed; an existing stack carries every port it
 * already has forward from its own manifest.
 */
function resolveStackAllocation(existing: StackRecord | null, observation: StackObservation): StackRecordAllocation {
	if (!existing) {
		return { ports: assertAllocationsAvailable(observation).ports }
	}
	// Drops port names devstack no longer allocates, such as the retired Rivet engine ports.
	const current = Object.fromEntries(
		STACK_PORT_NAMES.flatMap((name) => (existing.ports[name] === undefined ? [] : [[name, existing.ports[name]]])),
	) as StackPorts
	const missing = missingPortNames(existing.ports)
	if (missing.length === 0) return { ports: current }
	const taken = new Set(Object.values(existing.ports))
	const spare = Object.values(assertAllocationsAvailable(observation).ports).filter((port) => !taken.has(port))
	if (spare.length < missing.length) {
		throw new StackPlanningError({ reason: `Allocation input has no spare port for ${missing.join(', ')}` })
	}
	const added = Object.fromEntries(missing.map((name, index) => [name, spare[index]]))
	return { ports: { ...current, ...added } }
}

export function planStackSync(intent: SyncIntent, observation: StackObservation, inputs: PlanningInputs): StackPlan {
	const identity = createStackIdentity(intent.stackId)
	const existing = observation.registry.stacks[identity.id] ?? null
	if (existing && existing.worktreePath !== intent.repoRoot) {
		throw new StackPlanningError({
			reason: `Stack "${identity.id}" is already registered to ${existing.worktreePath}`,
		})
	}
	const candidate = projectStackRecord({
		identity,
		existing,
		worktreePath: intent.repoRoot,
		allocation: resolveStackAllocation(existing, observation),
		now: inputs.now,
		nativeIconIndex: inputs.nativeIconIndex,
		tabColor: existing?.tabColor ?? allocateStackColor(observation.registry, inputs.colorIndex),
	})
	const unchangedCandidate = existing ? { ...candidate, updatedAt: existing.updatedAt } : candidate
	const desired = existing && equal(existing, unchangedCandidate) ? existing : candidate
	const actions: StackAction[] = []
	const registryChange = change(existing, desired)
	if (registryChange) actions.push({ type: 'persist-registry', change: registryChange })
	const projectionChange = change(observation.workspaceStack, desired)
	if (projectionChange) actions.push({ type: 'install-workspace-projection', change: projectionChange })
	const routesChange = change(existing?.routes ?? null, desired.routes)
	if (routesChange) actions.push({ type: 'install-caddy-routes', change: routesChange })
	if (intent.compose) {
		if (!observation.composeRunning) actions.push({ type: 'start-compose', stack: desired })
		actions.push({ type: 'setup-postgres', stack: desired })
	}
	if (intent.seed) actions.push({ type: 'seed-instance-settings' })
	return {
		stackId: identity.id,
		repoRoot: intent.repoRoot,
		registryPath: intent.registryPath,
		desired,
		actions,
	}
}
