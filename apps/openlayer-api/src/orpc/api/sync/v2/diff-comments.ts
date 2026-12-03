import { rowsVisibleToUser } from '@openlayer/db/authz'
import { diffComments } from '@openlayer/db/tables/diff-comments'
import { and, getTableColumns } from 'drizzle-orm'

import {
	buildDrizzleOrderFromSorts,
	buildDrizzleWhereFromExpression,
	SyncFilterError,
} from '../../../../db/sync-filters'
import { logger } from '../../../../logger'
import { apiBaseSyncV2 } from '../../../base'

export const syncV2DiffCommentsProcedure = apiBaseSyncV2.sync.v2.diffComments.handler(
	async ({ input, context, errors }) => {
		const { where, sorts, limit, offset } = input
		const { userId } = context.auth
		const { db } = context.services

		try {
			const clientWhere = buildDrizzleWhereFromExpression(getTableColumns(diffComments), where, 'diff_comments')
			const orderBy = buildDrizzleOrderFromSorts(getTableColumns(diffComments), sorts, 'diff_comments')

			let query = db
				.select()
				.from(diffComments)
				.where(and(rowsVisibleToUser(diffComments, { userId: context.auth.userId }), clientWhere))
				.$dynamic()
			if (orderBy.length > 0) query = query.orderBy(...orderBy)
			query = query.limit(limit ?? 10000)
			if (offset !== undefined) query = query.offset(offset)

			return { rows: await query }
		} catch (error) {
			if (error instanceof SyncFilterError) {
				throw errors.BAD_REQUEST({ data: { message: error.message } })
			}
			logger.error(error, { procedure: 'syncDiffCommentsV2', userId })
			throw error
		}
	},
)
