import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { isBelowDaemonVersionFloor } from '@openlayer/openlayer-api-contract/daemon/version-floor'
import { and, eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { PostgresDb } from '../effects/services/postgres/postgres-db.service'

export interface DaemonHostKey {
	readonly hostId: string
	readonly userId: string
}

/**
 * Reads the version the host reported at its last heartbeat, from the primary so a daemon that just
 * updated and beat is not judged by a lagging replica. A host with no row has not beaten yet and passes.
 */
export const isHostBelowDaemonVersionFloor = (host: DaemonHostKey) =>
	Effect.gen(function* () {
		const postgres = yield* PostgresDb
		const [row] = yield* postgres.query(
			postgres.client
				.select({
					daemon_version: onlineHosts.daemon_version,
					distribution: onlineHosts.distribution,
					capabilities: onlineHosts.capabilities,
				})
				.from(onlineHosts)
				.where(and(eq(onlineHosts.host_id, host.hostId), eq(onlineHosts.user_id, host.userId)))
				.limit(1),
		)
		return row !== undefined && isBelowDaemonVersionFloor(row)
	})
