import { Effect, Option, Ref } from 'effect'

export interface CollectionOutage {
	/**
	 * Only the first failure of an outage and the recovery are logged and captured, so a host that
	 * can never collect something produces one warning instead of one per sample.
	 */
	readonly collectBestEffort: <A, E, R>(collect: Effect.Effect<A, E, R>) => Effect.Effect<Option.Option<A>, never, R>
}

export const makeCollectionOutage = (collected: string): Effect.Effect<CollectionOutage> =>
	Effect.gen(function* () {
		const failing = yield* Ref.make(false)

		const recordFailure = (error: unknown) =>
			Ref.getAndSet(failing, true).pipe(
				Effect.flatMap((wasFailing) =>
					wasFailing
						? Effect.void
						: Effect.logWarning(
								`Could not collect ${collected}; heartbeats continue without it`,
								error,
							).pipe(
								Effect.annotateLogs({
									error_type: 'host_machine_stats_collection_failed',
									collected,
									error,
								}),
							),
				),
			)

		const recordSuccess = Ref.getAndSet(failing, false).pipe(
			Effect.flatMap((wasFailing) =>
				wasFailing
					? Effect.logInfo(`Collecting ${collected} again`).pipe(Effect.annotateLogs({ collected }))
					: Effect.void,
			),
		)

		return {
			collectBestEffort: (collect) =>
				collect.pipe(
					Effect.tapError(recordFailure),
					Effect.tap(() => recordSuccess),
					Effect.option,
				),
		}
	})
