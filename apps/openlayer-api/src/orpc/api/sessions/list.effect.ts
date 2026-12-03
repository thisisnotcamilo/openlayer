import { taskSharedRowsVisibleTo } from '@openlayer/db/authz'
import { sessions } from '@openlayer/db/tables/sessions'
import { and, desc, eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../effect-base'

export const listSessionsEffectProcedure = effectOrpcBase.sessions.list.effect(function* ({ input, context, errors }) {
	const postgres = yield* PostgresDb

	const { taskId: filterTaskId, userId: filterUserId, limit, offset } = input
	const { userId } = context.auth

	const authWhere = taskSharedRowsVisibleTo(sessions, { userId })

	const additionalFilters = []
	if (filterTaskId) additionalFilters.push(eq(sessions.task_id, filterTaskId))
	if (filterUserId) additionalFilters.push(eq(sessions.resource_owner_user_id, filterUserId))

	const rows = yield* postgres
		.query(
			postgres.client
				.select()
				.from(sessions)
				.where(additionalFilters.length > 0 ? and(authWhere, ...additionalFilters) : authWhere)
				.orderBy(desc(sessions.created_at))
				.limit(limit)
				.offset(offset),
		)
		.pipe(
			Effect.tap((result) =>
				Effect.logInfo('Listed sessions').pipe(
					Effect.annotateLogs({
						count: result.length,
						userId,
						filterTaskId,
						filterUserId,
					}),
				),
			),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return { rows }
})
