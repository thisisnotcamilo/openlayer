import { taskSharedRowsVisibleTo } from '@openlayer/db/authz'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { and, asc, eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../../effect-base'

export const listSessionEventsProcedure = effectOrpcBase.sessions.events.list.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { sessionId, role: filterRole, limit, offset } = input
	const { userId } = context.auth

	const rows = yield* Effect.gen(function* () {
		const authWhere = taskSharedRowsVisibleTo(conversationEvents, { userId })

		const additionalFilters = [eq(conversationEvents.session_id, sessionId)]
		if (filterRole) additionalFilters.push(eq(conversationEvents.role, filterRole))

		return yield* postgres.query(
			postgres.client
				.select()
				.from(conversationEvents)
				.where(and(authWhere, ...additionalFilters))
				.orderBy(asc(conversationEvents.created_at))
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
