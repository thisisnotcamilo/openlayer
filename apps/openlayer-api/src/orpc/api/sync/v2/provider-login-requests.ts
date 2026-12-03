import { rowsVisibleToUser } from '@openlayer/db/authz'
import { providerLoginRequests } from '@openlayer/db/tables/provider-login-requests'
import { and, getTableColumns } from 'drizzle-orm'

import {
	buildDrizzleOrderFromSorts,
	buildDrizzleWhereFromExpression,
	SyncFilterError,
} from '../../../../db/sync-filters'
import { logger } from '../../../../logger'
import { apiBaseSyncV2 } from '../../../base'

export const syncV2ProviderLoginRequestsProcedure = apiBaseSyncV2.sync.v2.providerLoginRequests.handler(
	async ({ input, context, errors }) => {
		const { where, sorts, limit, offset } = input
		const { userId } = context.auth
		const { db } = context.services

		try {
			const authWhere = rowsVisibleToUser(providerLoginRequests, { userId })
			const clientWhere = buildDrizzleWhereFromExpression(
				getTableColumns(providerLoginRequests),
				where,
				'provider_login_requests',
			)
			const orderBy = buildDrizzleOrderFromSorts(
				getTableColumns(providerLoginRequests),
				sorts,
				'provider_login_requests',
			)
			let query = db.select().from(providerLoginRequests).where(and(authWhere, clientWhere)).$dynamic()
			if (orderBy.length > 0) query = query.orderBy(...orderBy)
			query = query.limit(limit ?? 10000)
			if (offset !== undefined) query = query.offset(offset)
			return { rows: await query }
		} catch (error) {
			if (error instanceof SyncFilterError) {
				throw errors.BAD_REQUEST({ data: { message: error.message } })
			}
			logger.error(error, { error_type: 'sync_query', table: 'provider_login_requests_v2', hasWhere: !!where })
			throw error
		}
	},
)
