import { userIdentities } from '@openlayer/db/tables/user-identities'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'

/**
 * The user and org always come from the daemon token, never from input: this identity drives
 * merged-PR credit, so the daemon may only write its own mapping. The GitHub side is
 * self-attested and unverified server-side, and two org members can claim the same external_id.
 */
export const setGithubIdentityProcedure = effectOrpcDaemonBase.users.setGithubIdentity.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId } = context.auth

	yield* postgres
		.query(
			postgres.client
				.insert(userIdentities)
				.values({
					user_id: userId,
					provider: 'github',
					external_id: input.externalId,
					external_login: input.login,
					email: input.email,
					source: 'daemon_gh_cli',
				})
				.onConflictDoUpdate({
					target: [userIdentities.provider, userIdentities.user_id],
					set: {
						external_id: input.externalId,
						external_login: input.login,
						email: input.email,
						source: 'daemon_gh_cli',
						updated_at: BigInt(Date.now()),
					},
				}),
		)
		.pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return { ok: true }
})
