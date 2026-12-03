import type { HostMachine, HostStats } from '@openlayer/db/zodschemas/host-machine-stats'
import { Context, type Effect } from 'effect'

export interface HostMachineStatsSnapshot {
	readonly machine: HostMachine | undefined
	readonly stats: HostStats | undefined
}

export class HostMachineStats extends Context.Service<
	HostMachineStats,
	{
		readonly current: Effect.Effect<HostMachineStatsSnapshot>
	}
>()('HostMachineStats') {}
