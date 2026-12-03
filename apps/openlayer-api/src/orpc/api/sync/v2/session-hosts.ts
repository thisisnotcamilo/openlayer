import { sessionHostColumns, sessionHostsVisibleTo } from '@openlayer/db/authz'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { and } from 'drizzle-orm'

import {
	buildDrizzleOrderFromSorts,
	buildDrizzleWhereFromExpression,
	SyncFilterError,
} from '../../../../db/sync-filters'
import { logger } from '../../../../logger'
import { apiBaseSyncV2 } from '../../../base'

export const syncV2SessionHostsProcedure = apiBaseSyncV2.sync.v2.sessionHosts.handler(
	async ({ input, context, errors }) => {
		const { where, sorts, limit, offset } = input
		const { db } = context.services

		try {
			const clientWhere = buildDrizzleWhereFromExpression(sessionHostColumns, where, 'session_hosts')
			const orderBy = buildDrizzleOrderFromSorts(sessionHostColumns, sorts, 'session_hosts')

			let query = db
				.select(sessionHostColumns)
				.from(onlineHosts)
				.where(and(sessionHostsVisibleTo({ userId: context.auth.userId }), clientWhere))
				.$dynamic()

			if (orderBy.length > 0) query = query.orderBy(...orderBy)
			query = query.limit(limit ?? 10000)
			if (offset !== undefined) query = query.offset(offset)

			const rows = await query
			return { rows }
		} catch (error) {
			if (error instanceof SyncFilterError) {
				throw errors.BAD_REQUEST({ data: { message: error.message } })
			}
			logger.error(error, { error_type: 'sync_query', table: 'session_hosts_v2', hasWhere: !!where })
			throw error
		}
	},
)
