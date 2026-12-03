import type { HostModelCatalog } from '@openlayer/schemas/zod/model-catalog'
import { Context, Effect, Option } from 'effect'

/**
 * A provider that could not be probed is recorded as unavailable with a reason rather than
 * failing the whole catalog, so the picker can fall back per provider.
 */
export class HostModelCatalogSource extends Context.Service<
	HostModelCatalogSource,
	{
		readonly snapshot: Effect.Effect<Option.Option<HostModelCatalog>>
		/** Concurrent calls share one run. */
		readonly refresh: Effect.Effect<HostModelCatalog>
		readonly awaitFirstProbe: Effect.Effect<void>
		/** The daemon forks this once at startup; constructing the service alone touches nothing. */
		readonly run: Effect.Effect<never>
	}
>()('HostModelCatalogSource') {}

export const hostModelCatalogSnapshot: Effect.Effect<Option.Option<HostModelCatalog>> = Effect.serviceOption(
	HostModelCatalogSource,
).pipe(
	Effect.flatMap(
		Option.match({
			onNone: () => Effect.succeedNone,
			onSome: (source) => source.snapshot,
		}),
	),
)
