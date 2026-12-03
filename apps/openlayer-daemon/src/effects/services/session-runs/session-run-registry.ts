import { Context, Effect, Layer, type Scope } from 'effect'

interface SessionRunRegistryInput {
	readonly sessionId: string
}

interface ForkExclusiveSessionRunInput<E> extends SessionRunRegistryInput {
	readonly run: Effect.Effect<void, E>
}

export interface SessionRunRegistryService {
	/** The session stays registered until the forked run ends, however it ends. */
	readonly forkExclusiveSessionRun: <E>(
		input: ForkExclusiveSessionRunInput<E>,
	) => Effect.Effect<boolean, never, Scope.Scope>
	readonly isSessionRunInFlight: (input: SessionRunRegistryInput) => Effect.Effect<boolean>
	readonly inFlightSessionIds: Effect.Effect<ReadonlyArray<string>>
}

/** Legacy launches and V2 handoffs share one registry so a session never runs twice, whichever path notices it first. */
export class SessionRunRegistry extends Context.Service<SessionRunRegistry, SessionRunRegistryService>()(
	'SessionRunRegistry',
) {}

export const SessionRunRegistryLive = Layer.effect(
	SessionRunRegistry,
	Effect.sync(() => {
		const inFlight = new Set<string>()
		return SessionRunRegistry.of({
			forkExclusiveSessionRun: ({ sessionId, run }) =>
				Effect.gen(function* () {
					if (inFlight.has(sessionId)) return false
					inFlight.add(sessionId)
					yield* run.pipe(Effect.ensuring(Effect.sync(() => inFlight.delete(sessionId))), Effect.forkScoped)
					return true
				}),
			isSessionRunInFlight: ({ sessionId }) => Effect.sync(() => inFlight.has(sessionId)),
			inFlightSessionIds: Effect.sync(() => [...inFlight]),
		})
	}),
)
