import { useAuth } from '@openlayer/auth-client/react'
import { useRouter } from '@tanstack/react-router'
import { type ReactNode, useEffect } from 'react'

import { createPreloadService } from '@/services/preload-service'

export function PreloadServiceProvider({ children }: { children: ReactNode }) {
	const router = useRouter()
	const { user, authorizedFetch } = useAuth()

	useEffect(() => {
		if (!user?.id) {
			router.update({ context: { ...router.options.context, preloadService: null } })
			return
		}

		const preloadService = createPreloadService({
			userId: user.id,
			fetchClient: authorizedFetch,
		})

		router.update({ context: { ...router.options.context, preloadService } })
	}, [user?.id, authorizedFetch, router])

	return children
}
