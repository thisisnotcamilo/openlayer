import { and, eq, max, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'

export function useRecentDirectories(hostId: string | undefined, userId?: string | null): string[] {
	const { sessionsCollection } = useSync()

	const { data } = useLiveQuery(
		(q) => {
			if (!hostId || !userId) return undefined
			return q
				.from({ sessions: sessionsCollection })
				.where(({ sessions }) => and(eq(sessions.host_id, hostId), eq(sessions.created_by, userId)))
				.groupBy(({ sessions }) => sessions.working_directory)
				.select(({ sessions }) => ({
					working_directory: sessions.working_directory,
					last_used: max(sessions.last_activity_at),
				}))
		},
		[sessionsCollection, hostId, userId],
	)

	return useMemo(() => {
		const recentDirectories = data ?? []
		return [...recentDirectories]
			.sort((a, b) => {
				const aLastUsed = Number(a.last_used ?? 0n)
				const bLastUsed = Number(b.last_used ?? 0n)
				if (bLastUsed !== aLastUsed) {
					return bLastUsed - aLastUsed
				}
				return (a.working_directory ?? '').localeCompare(b.working_directory ?? '')
			})
			.map((row) => row.working_directory)
			.filter((dir): dir is string => dir !== null && dir !== '')
			.slice(0, 100)
	}, [data])
}
