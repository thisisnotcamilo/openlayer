import { rowsVisibleToUser } from '@openlayer/db/authz'
import { artifactComments } from '@openlayer/db/tables/artifact-comments'
import { and, getTableColumns } from 'drizzle-orm'

import {
	buildDrizzleOrderFromSorts,
	buildDrizzleWhereFromExpression,
	SyncFilterError,
} from '../../../../db/sync-filters'
import { logger } from '../../../../logger'
import { apiBaseSyncV2 } from '../../../base'

export const syncV2ArtifactCommentsProcedure = apiBaseSyncV2.sync.v2.artifactComments.handler(
	async ({ input, context, errors }) => {
		const { where, sorts, limit, offset } = input
		const { userId } = context.auth
		const { db } = context.services

		try {
			const clientWhere = buildDrizzleWhereFromExpression(
				getTableColumns(artifactComments),
				where,
				'artifact_comments',
			)
			const orderBy = buildDrizzleOrderFromSorts(getTableColumns(artifactComments), sorts, 'artifact_comments')

			let query = db
				.select()
				.from(artifactComments)
				.where(and(rowsVisibleToUser(artifactComments, { userId: context.auth.userId }), clientWhere))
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
			logger.error(error, { procedure: 'syncArtifactCommentsV2', userId })
			throw error
		}
	},
)
