import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { and, eq } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'

export async function validateHostOwnership(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	hostId: string,
	userId: string,
): Promise<boolean> {
	const [host] = await tx
		.select({ host_id: onlineHosts.host_id })
		.from(onlineHosts)
		.where(and(eq(onlineHosts.host_id, hostId), eq(onlineHosts.user_id, userId), eq(onlineHosts.status, 'online')))
		.limit(1)

	return !!host
}
