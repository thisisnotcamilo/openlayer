import { Context, Data, Effect, Layer } from 'effect'
import postgres from 'postgres'

/** The migrator inserts the one instance settings row; local testing needs the subagent settings on. */
const INSTANCE_SETTINGS_SEED_SQL = `UPDATE organization_settings SET
  experimental_subagents_enabled = true,
  haiku_research_subagents_enabled = true`

interface SeedInstanceSettingsInput {
	readonly databaseUrl: string
}

export class InstanceSettingsSeedPersistenceError extends Data.TaggedError('InstanceSettingsSeedPersistenceError')<{
	readonly reason: string
	readonly cause?: unknown
}> {}

class InstanceSettingsSeedError extends Data.TaggedError('InstanceSettingsSeedError')<{
	readonly reason: string
	readonly cause: InstanceSettingsSeedPersistenceError
}> {}

export interface InstanceSettingsSeedPersistenceShape {
	readonly update: (input: SeedInstanceSettingsInput) => Effect.Effect<void, InstanceSettingsSeedPersistenceError>
}

export class InstanceSettingsSeedPersistence extends Context.Service<
	InstanceSettingsSeedPersistence,
	InstanceSettingsSeedPersistenceShape
>()('devstack/InstanceSettingsSeedPersistence') {}

export interface InstanceSettingsSeedShape {
	readonly seed: (input: SeedInstanceSettingsInput) => Effect.Effect<void, InstanceSettingsSeedError>
}

export class InstanceSettingsSeed extends Context.Service<InstanceSettingsSeed, InstanceSettingsSeedShape>()(
	'devstack/InstanceSettingsSeed',
) {}

export const InstanceSettingsSeedPersistenceLive = Layer.succeed(InstanceSettingsSeedPersistence, {
	update: ({ databaseUrl }) =>
		Effect.tryPromise({
			try: async () => {
				const sql = postgres(databaseUrl, { max: 1 })
				try {
					await sql.unsafe(INSTANCE_SETTINGS_SEED_SQL)
				} finally {
					await sql.end()
				}
			},
			catch: (cause) => new InstanceSettingsSeedPersistenceError({ reason: String(cause), cause }),
		}).pipe(Effect.withSpan('devstack.seed_instance_settings.persist')),
} satisfies InstanceSettingsSeedPersistenceShape)

export const InstanceSettingsSeedLive = Layer.effect(
	InstanceSettingsSeed,
	Effect.gen(function* () {
		const persistence = yield* InstanceSettingsSeedPersistence
		return {
			seed: (input) =>
				persistence.update(input).pipe(
					Effect.tapError(() => Effect.logError('Devstack instance settings seed failed')),
					Effect.catchTag('InstanceSettingsSeedPersistenceError', (error) =>
						Effect.fail(new InstanceSettingsSeedError({ reason: error.reason, cause: error })),
					),
					Effect.withSpan('devstack.seed_instance_settings'),
				),
		} satisfies InstanceSettingsSeedShape
	}),
)
