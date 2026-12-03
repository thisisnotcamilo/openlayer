import { tasksVisibleTo } from '@openlayer/db/authz'
import { tasks } from '@openlayer/db/tables/tasks'
import { and, desc, eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../effect-base'

export const listTasksProcedure = effectOrpcBase.tasks.list.effect(function* ({ input, context, errors }) {
	const postgres = yield* PostgresDb
	const { userId: filterUserId, limit, offset } = input
	const { userId } = context.auth

	const rows = yield* Effect.gen(function* () {
		const authWhere = tasksVisibleTo({ userId })

		return yield* postgres.query(
			postgres.client
				.select()
				.from(tasks)
				.where(filterUserId ? and(authWhere, eq(tasks.resource_owner_user_id, filterUserId)) : authWhere)
				.orderBy(desc(tasks.created_at))
				.limit(limit)
				.offset(offset),
		)
	}).pipe(
		Effect.tapError((e) => Effect.logError(e)),
		Effect.catchTags({
			PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
		}),
	)

	return { rows }
})
