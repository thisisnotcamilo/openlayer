import { hostAliases } from '@openlayer/db/tables/host-aliases'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../effect-base'

export const listHostAliasesEffectProcedure = effectOrpcBase.hosts.alias.list.effect(function* ({ context, errors }) {
	const postgres = yield* PostgresDb

	const { userId } = context.auth

	const aliases = yield* postgres
		.query(
			postgres.client
				.select({
					hostId: hostAliases.host_id,
					displayName: hostAliases.display_name,
				})
				.from(hostAliases)
				.where(eq(hostAliases.user_id, userId)),
		)
		.pipe(
			Effect.mapError((error) =>
				error.retryable ? errors.SERVICE_UNAVAILABLE() : errors.INTERNAL_SERVER_ERROR(),
			),
		)

	return { aliases }
})
