import { rowsVisibleToUser } from '@openlayer/db/authz'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { and, getTableColumns } from 'drizzle-orm'

import {
	buildDrizzleOrderFromSorts,
	buildDrizzleWhereFromExpression,
	SyncFilterError,
} from '../../../../db/sync-filters'
import { logger } from '../../../../logger'
import { apiBaseSyncV2 } from '../../../base'

export const syncV2QueuedMessagesProcedure = apiBaseSyncV2.sync.v2.queuedMessages.handler(
	async ({ input, context, errors }) => {
		const { where, sorts, limit, offset } = input
		const { db } = context.services

		try {
			const clientWhere = buildDrizzleWhereFromExpression(
				getTableColumns(queuedMessages),
				where,
				'queued_messages',
			)
			const orderBy = buildDrizzleOrderFromSorts(getTableColumns(queuedMessages), sorts, 'queued_messages')

			let query = db
				.select()
				.from(queuedMessages)
				.where(and(rowsVisibleToUser(queuedMessages, { userId: context.auth.userId }), clientWhere))
				.$dynamic()

			if (orderBy.length > 0) {
				query = query.orderBy(...orderBy)
			}
			query = query.limit(limit ?? 10000)
			if (offset !== undefined) {
				query = query.offset(offset)
			}

			return { rows: await query }
		} catch (error) {
			if (error instanceof SyncFilterError) {
				throw errors.BAD_REQUEST({ data: { message: error.message } })
			}
			logger.error(error, { error_type: 'sync_query', table: 'queued_messages_v2', hasWhere: !!where })
			throw error
		}
	},
)
