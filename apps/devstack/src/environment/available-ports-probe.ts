import { Context, Data, Effect, Layer } from 'effect'

import { ensureStackPorts } from '../lib/ports'
import type { StackAllocations } from '../sync/stack-sync.types'

class AvailablePortsProbeError extends Data.TaggedError('AvailablePortsProbeError')<{
	readonly reason: string
	readonly cause?: unknown
}> {}

export interface AvailablePortsProbeShape {
	readonly allocate: (input: {
		readonly excludedPorts: ReadonlySet<number>
	}) => Effect.Effect<StackAllocations, AvailablePortsProbeError>
}

export class AvailablePortsProbe extends Context.Service<AvailablePortsProbe, AvailablePortsProbeShape>()(
	'devstack/AvailablePortsProbe',
) {}

export const AvailablePortsProbeLive = Layer.succeed(AvailablePortsProbe, {
	allocate: ({ excludedPorts }) =>
		Effect.tryPromise({
			try: async () => {
				return { ports: await ensureStackPorts(undefined, new Set(excludedPorts)) }
			},
			catch: (cause) => new AvailablePortsProbeError({ reason: String(cause), cause }),
		}).pipe(Effect.withSpan('devstack.environment.probe_available_ports')),
} satisfies AvailablePortsProbeShape)
