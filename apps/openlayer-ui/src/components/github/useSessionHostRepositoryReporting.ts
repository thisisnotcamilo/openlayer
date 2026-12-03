import {
	type DaemonVersionFloorFields,
	isBelowDaemonVersionFloor,
} from '@openlayer/openlayer-api-contract/daemon/version-floor'
import { eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'

export interface SessionHostRepositoryReporting {
	/**
	 * `unknown` while the session or its host row has not synced: never a reason to explain anything.
	 * `owner_only` is another user's host, whose daemon version only its owner can read.
	 */
	readonly state: 'unknown' | 'owner_only' | 'reports' | 'cannot_report'
	readonly hostName: string | null
}

export function deriveSessionHostRepositoryReporting(
	ownHost: (DaemonVersionFloorFields & { host_name: string | null }) | undefined,
	sharedHost: { host_name: string | null } | undefined,
): SessionHostRepositoryReporting {
	if (ownHost) {
		return {
			state: isBelowDaemonVersionFloor(ownHost) ? 'cannot_report' : 'reports',
			hostName: ownHost.host_name ?? null,
		}
	}
	if (sharedHost) return { state: 'owner_only', hostName: sharedHost.host_name ?? null }
	return { state: 'unknown', hostName: null }
}

/**
 * Whether the daemon running a session can report the repositories it works in. A daemon below the
 * version floor reads as `cannot_report`, so the pull request panel can say why it has nothing
 * rather than showing an empty branch list.
 */
export function useSessionHostRepositoryReporting(sessionId: string | null): SessionHostRepositoryReporting {
	const { sessionsCollection, onlineHostsCollection, sessionHostsCollection } = useSync()
	const { data: sessions } = useLiveQuery(
		(q) =>
			sessionId
				? q.from({ sessions: sessionsCollection }).where(({ sessions }) => eq(sessions.id, sessionId))
				: undefined,
		[sessionsCollection, sessionId],
	)
	const hostId = sessions?.[0]?.host_id ?? null
	const { data: hosts } = useLiveQuery(
		(q) =>
			hostId
				? q
						.from({ hosts: onlineHostsCollection })
						.where(({ hosts }) => eq(hosts.host_id, hostId))
						.select(({ hosts }) => ({
							host_name: hosts.host_name,
							daemon_version: hosts.daemon_version,
							distribution: hosts.distribution,
							capabilities: hosts.capabilities,
						}))
				: undefined,
		[onlineHostsCollection, hostId],
	)
	const { data: sharedHosts } = useLiveQuery(
		(q) =>
			hostId
				? q
						.from({ hosts: sessionHostsCollection })
						.where(({ hosts }) => eq(hosts.host_id, hostId))
						.select(({ hosts }) => ({ host_name: hosts.host_name }))
				: undefined,
		[sessionHostsCollection, hostId],
	)

	return deriveSessionHostRepositoryReporting(hosts?.[0], sharedHosts?.[0])
}
