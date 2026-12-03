import { and, eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'

interface HostRegistrationIdentity {
	hostId: string
	userId: string
}

export function useIsHostOnline(identity: HostRegistrationIdentity | undefined | null) {
	const { onlineHostsCollection } = useSync()
	const hostId = identity?.hostId
	const userId = identity?.userId

	const result = useLiveQuery(
		(q) => {
			if (!hostId || !userId) return undefined
			return q
				.from({ hosts: onlineHostsCollection })
				.select(({ hosts }) => ({
					status: hosts.status,
				}))
				.where(({ hosts }) => and(eq(hosts.host_id, hostId), eq(hosts.user_id, userId)))
		},
		[onlineHostsCollection, hostId, userId],
	)

	if (!hostId || !userId) {
		return { isOnline: true, isLoading: false }
	}

	const isLoading = !result.isReady
	const isOnline = result.data?.[0]?.status === 'online'

	return { isOnline, isLoading }
}
