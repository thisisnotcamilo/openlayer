import { rowsVisibleToUser } from '@openlayer/db/authz'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { and, getTableColumns } from 'drizzle-orm'

import {
	buildDrizzleOrderFromSorts,
	buildDrizzleWhereFromExpression,
	SyncFilterError,
} from '../../../../db/sync-filters'
import { logger } from '../../../../logger'
import { apiBaseSyncV2 } from '../../../base'

export const syncV2OnlineHostsProcedure = apiBaseSyncV2.sync.v2.onlineHosts.handler(
	async ({ input, context, errors }) => {
		const { where, sorts, limit, offset } = input
		const { db } = context.services

		try {
			const clientWhere = buildDrizzleWhereFromExpression(getTableColumns(onlineHosts), where, 'online_hosts')
			const orderBy = buildDrizzleOrderFromSorts(getTableColumns(onlineHosts), sorts, 'online_hosts')

			let query = db
				.select()
				.from(onlineHosts)
				.where(and(rowsVisibleToUser(onlineHosts, { userId: context.auth.userId }), clientWhere))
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
			logger.error(error, { error_type: 'sync_query', table: 'online_hosts_v2', hasWhere: !!where })
			throw error
		}
	},
)
