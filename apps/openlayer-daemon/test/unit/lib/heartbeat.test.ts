import { Duration, Layer, ManagedRuntime } from 'effect'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type {
	HostMachineStats,
	HostMachineStatsSnapshot,
} from '../../../src/effects/services/host-machine-stats/host-machine-stats.service'
import { HEARTBEAT_TIMEOUT, HeartbeatError, startHeartbeat } from '../../../src/lib/heartbeat'
import { type HostUsageLimits, HostUsageLimitsLive } from '../../../src/lib/usage-limits/host-usage-limits'
import type { ORPCClient } from '../../../src/orpc/client'
import { EMPTY_HOST_MACHINE_STATS, makeHostMachineStatsTestLayer } from '../../helpers/host-machine-stats'

type HeartbeatProcedure = ORPCClient['hosts']['heartbeat']
type HeartbeatMock = ReturnType<
	typeof vi.fn<
		(
			input: Parameters<HeartbeatProcedure>[0],
			options?: Parameters<HeartbeatProcedure>[1],
		) => ReturnType<HeartbeatProcedure>
	>
>

const capabilities = { distribution: 'cli' } as const

const heartbeatMock = (): HeartbeatMock => vi.fn(async () => ({ updateRequest: null }))

const heartbeatTimeoutMs = Duration.toMillis(HEARTBEAT_TIMEOUT)

const neverSettles = (signals: AbortSignal[]) => (_input: unknown, options?: { signal?: AbortSignal }) => {
	if (options?.signal) signals.push(options.signal)
	return new Promise<never>(() => {})
}

const makeOrpc = (heartbeat: HeartbeatMock) => ({ hosts: { heartbeat, shutdown: vi.fn() } }) as unknown as ORPCClient

describe('startHeartbeat', () => {
	let runtime: ManagedRuntime.ManagedRuntime<HostUsageLimits | HostMachineStats, never>

	beforeEach(() => {
		vi.useFakeTimers()
		runtime = ManagedRuntime.make(Layer.mergeAll(HostUsageLimitsLive, makeHostMachineStatsTestLayer()))
	})

	afterEach(async () => {
		await runtime.dispose()
		vi.useRealTimers()
	})

	test('attaches the newest host machine stats to every beat', async () => {
		const heartbeat = heartbeatMock()
		const machine = {
			os: 'Ubuntu 26.04 LTS',
			arch: 'x64',
			cpuModel: 'AMD EPYC 7763',
			cpuCores: 8,
			memTotalBytes: 34_359_738_368,
			uptimeSec: 60,
		}
		const stats = { capturedAt: 1_000, cpuPct: 40, memUsedBytes: 1, memTotalBytes: 2, sessionCount: 3 }
		let snapshot: HostMachineStatsSnapshot = EMPTY_HOST_MACHINE_STATS
		const statsRuntime = ManagedRuntime.make(
			Layer.mergeAll(
				HostUsageLimitsLive,
				makeHostMachineStatsTestLayer(() => snapshot),
			),
		)
		const running = await startHeartbeat(statsRuntime, 'host-1', makeOrpc(heartbeat), capabilities)
		snapshot = { machine, stats }
		await vi.advanceTimersByTimeAsync(15_000)
		running.stop()
		await statsRuntime.dispose()

		expect(heartbeat.mock.calls[0]?.[0]).toMatchObject({ machine: undefined, stats: undefined })
		expect(heartbeat.mock.calls[1]?.[0]).toMatchObject({ machine, stats })
	})

	test('aborts a beat that never settles and still sends the next one', async () => {
		const signals: AbortSignal[] = []
		const heartbeat = heartbeatMock()
			.mockResolvedValueOnce({ updateRequest: null })
			.mockImplementationOnce(neverSettles(signals))
		const running = await startHeartbeat(runtime, 'host-1', makeOrpc(heartbeat), capabilities)

		await vi.advanceTimersByTimeAsync(15_000)
		expect(heartbeat).toHaveBeenCalledTimes(2)
		expect(signals[0]?.aborted).toBe(false)

		await vi.advanceTimersByTimeAsync(heartbeatTimeoutMs)
		expect(signals[0]?.aborted).toBe(true)

		await vi.advanceTimersByTimeAsync(16_000)
		running.stop()

		expect(heartbeat).toHaveBeenCalledTimes(3)
	})

	test('retries a registering beat that never settles until one lands', async () => {
		const signals: AbortSignal[] = []
		const heartbeat = heartbeatMock().mockImplementationOnce(neverSettles(signals))

		const startup = startHeartbeat(runtime, 'host-1', makeOrpc(heartbeat), capabilities)
		await vi.advanceTimersByTimeAsync(heartbeatTimeoutMs)
		expect(signals[0]?.aborted).toBe(true)
		expect(heartbeat).toHaveBeenCalledTimes(1)

		await vi.advanceTimersByTimeAsync(5_000)
		const running = await startup
		running.stop()

		expect(heartbeat).toHaveBeenCalledTimes(2)
	})

	test('rejects a registering beat the API refuses without retrying', async () => {
		const refusal = Object.assign(new Error('host not found'), { status: 404 })
		const heartbeat = heartbeatMock().mockRejectedValueOnce(refusal)

		const error = await startHeartbeat(runtime, 'host-1', makeOrpc(heartbeat), capabilities).catch(
			(cause: unknown) => cause,
		)

		expect(error).toBeInstanceOf(HeartbeatError)
		expect(heartbeat).toHaveBeenCalledTimes(1)
	})
})
