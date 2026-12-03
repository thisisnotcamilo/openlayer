import { approvals } from '@openlayer/db/tables/approvals'
import { and, eq, inArray } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'

interface RejectPendingApprovalsOptions {
	sessionId?: string
	sessionIds?: string[]
	hostId: string
	comment: string
}

export async function rejectPendingApprovals(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	options: RejectPendingApprovalsOptions,
): Promise<void> {
	const { sessionId, sessionIds, hostId, comment } = options

	const sessionFilter = sessionId
		? eq(approvals.session_id, sessionId)
		: sessionIds?.length
			? inArray(approvals.session_id, sessionIds)
			: null

	if (!sessionFilter) return

	await tx
		.update(approvals)
		.set({
			status: 'denied',
			comment,
			responded_at: BigInt(Date.now()),
		})
		.where(and(sessionFilter, eq(approvals.host_id, hostId), eq(approvals.status, 'pending')))
}
