import { hostname } from 'node:os'

import { DAEMON_CAPABILITIES } from '@openlayer/openlayer-api-contract/daemon/heartbeat'
import type { HostModelCatalog } from '@openlayer/schemas/zod/model-catalog'
import { Data, Duration, Effect, Fiber, type ManagedRuntime, Schedule, Stream } from 'effect'

import { HostMachineStats } from '@/effects/services/host-machine-stats/host-machine-stats.service'
import { BUILD_VERSION } from '@/lib/macros'
import { HostUsageLimits } from '@/lib/usage-limits/host-usage-limits'
import type { ManagedDaemonRuntimeConfig } from '@/managed-daemon-start'
import type { ORPCClient } from '@/orpc/client'
import { shouldRetryORPCRequest } from '@/orpc/retry-policy'

// Keep well under the sweeper's STALE_DAEMON_AFTER_MS (120s): a host is swept after missing 8
// consecutive beats.
const HEARTBEAT_INTERVAL = Duration.seconds(15)
// A connection that died while the machine slept never settles; abort the beat so the next one runs.
export const HEARTBEAT_TIMEOUT = Duration.seconds(10)
const REGISTERING_BEAT_RETRY_INTERVAL = Duration.seconds(5)
const REGISTERING_BEAT_RETRIES = 24
// A rate-limit change is pushed after this quiet window so the UI reacts before the regular
// interval, while a burst of events still costs one request.
const USAGE_LIMITS_PUSH_DELAY = Duration.seconds(1)

export interface HeartbeatCapabilities {
	readonly distribution: 'cli' | 'desktop'
}

export const deriveHeartbeatCapabilities = (
	config: Pick<ManagedDaemonRuntimeConfig, 'distribution'>,
): HeartbeatCapabilities => ({
	distribution: config.distribution,
})

export interface HeartbeatModelCatalogSnapshot {
	readonly current: () => HostModelCatalog | undefined
}

export interface Heartbeat {
	readonly stop: () => void
}

export class HeartbeatError extends Data.TaggedError('HeartbeatError')<{
	readonly hostId: string
	readonly cause: unknown
}> {
	override get message() {
		return `Could not send heartbeat for host ${this.hostId}`
	}
}

interface HeartbeatTarget {
	readonly hostId: string
	readonly orpc: ORPCClient
	readonly capabilities: HeartbeatCapabilities
	readonly modelCatalog: HeartbeatModelCatalogSnapshot | undefined
}

const sendHeartbeat = (target: HeartbeatTarget) =>
	Effect.gen(function* () {
		const usageLimits = yield* HostUsageLimits
		const codingAgentUsageLimits = yield* usageLimits.current
		const hostMachineStats = yield* HostMachineStats
		const { machine, stats } = yield* hostMachineStats.current
		yield* Effect.tryPromise({
			try: (signal) =>
				target.orpc.hosts.heartbeat(
					{
						hostId: target.hostId,
						hostName: hostname(),
						daemonVersion: BUILD_VERSION ?? undefined,
						capabilities: [...DAEMON_CAPABILITIES],
						supportedModels: target.modelCatalog?.current(),
						distribution: target.capabilities.distribution,
						codingAgentUsageLimits,
						machine,
						stats,
					},
					{ signal },
				),
			catch: (cause) => new HeartbeatError({ hostId: target.hostId, cause }),
		}).pipe(
			Effect.timeout(HEARTBEAT_TIMEOUT),
			Effect.catchTag('TimeoutError', (cause) =>
				Effect.fail(new HeartbeatError({ hostId: target.hostId, cause })),
			),
		)
	})

const sendHeartbeatLoggingFailure = (target: HeartbeatTarget) =>
	sendHeartbeat(target).pipe(
		Effect.tapError((error) =>
			Effect.logError('Failed to send heartbeat').pipe(Effect.annotateLogs({ hostId: target.hostId, error })),
		),
		Effect.ignore,
	)

// The first beat completes before returning, and a final failure rejects, so the daemon never
// dispatches sessions for a host the API has not registered online.
export async function startHeartbeat(
	runtime: ManagedRuntime.ManagedRuntime<HostUsageLimits | HostMachineStats, unknown>,
	hostId: string,
	orpc: ORPCClient,
	capabilities: HeartbeatCapabilities,
	modelCatalog?: HeartbeatModelCatalogSnapshot,
): Promise<Heartbeat> {
	const target: HeartbeatTarget = { hostId, orpc, capabilities, modelCatalog }
	await runtime.runPromise(
		sendHeartbeat(target).pipe(
			Effect.tapError((error) =>
				Effect.logWarning('Registering heartbeat failed').pipe(Effect.annotateLogs({ hostId, error })),
			),
			Effect.retry({
				schedule: Schedule.spaced(REGISTERING_BEAT_RETRY_INTERVAL),
				times: REGISTERING_BEAT_RETRIES,
				while: (error) => shouldRetryORPCRequest(error.cause),
			}),
		),
	)

	const beat = sendHeartbeatLoggingFailure(target)
	const onInterval = Effect.sleep(HEARTBEAT_INTERVAL).pipe(Effect.andThen(beat), Effect.forever)
	const onUsageLimitChange = HostUsageLimits.pipe(
		Effect.flatMap((usageLimits) =>
			usageLimits.changes.pipe(
				Stream.debounce(USAGE_LIMITS_PUSH_DELAY),
				Stream.runForEach(() => beat),
			),
		),
	)
	const fiber = runtime.runFork(Effect.all([onInterval, onUsageLimitChange], { concurrency: 'unbounded' }))

	return {
		stop: () => {
			runtime.runFork(Fiber.interrupt(fiber))
		},
	}
}

export async function sendShutdown(orpc: ORPCClient, hostId: string, reason?: string) {
	return orpc.hosts.shutdown({ hostId, reason })
}
