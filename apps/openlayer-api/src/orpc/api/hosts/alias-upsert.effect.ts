import { hostAliases } from '@openlayer/db/tables/host-aliases'
import { Effect } from 'effect'

import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../effect-base'

export const upsertHostAliasEffectProcedure = effectOrpcBase.hosts.alias.upsert.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb

	const { userId } = context.auth

	yield* postgres
		.query(
			postgres.client
				.insert(hostAliases)
				.values({
					host_id: input.hostId,
					user_id: userId,
					display_name: input.displayName,
				})
				.onConflictDoUpdate({
					target: [hostAliases.host_id, hostAliases.user_id],
					set: { display_name: input.displayName },
				}),
		)
		.pipe(
			Effect.mapError((error) =>
				error.retryable ? errors.SERVICE_UNAVAILABLE() : errors.INTERNAL_SERVER_ERROR(),
			),
		)

	return { hostId: input.hostId, displayName: input.displayName }
})
