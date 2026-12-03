import { useAuth } from '@openlayer/auth-client/react'
import { useQuery } from '@tanstack/react-query'

import { useOpenlayerApi } from '@/orpc/client'

// Sign-in cache invalidation is handled globally by SyncProvider's
// `queryClient.resetQueries()`.
export function useUserInfo() {
	const { queryClient } = useOpenlayerApi()
	const { user } = useAuth()

	const { data, isLoading } = useQuery({
		...queryClient.auth.user.info.queryOptions({}),
		staleTime: Number.POSITIVE_INFINITY,
		enabled: !!user,
	})

	return {
		userId: data?.userId,
		// Server-computed so the client never re-derives who may open advanced metrics.
		advancedMetricsVisible: data?.advancedMetricsVisible ?? false,
		commitTrackingEnabled: data?.commitTrackingEnabled ?? false,
		prTrackingEnabled: data?.prTrackingEnabled ?? false,
		isLoading,
	}
}
