import { AuthProvider as AuthClientProvider, useAuth } from '@openlayer/auth-client/react'
import { SyncGridAnimation } from '@openlayer/ui/components/sync-grid-animation'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { type FC, type PropsWithChildren, useEffect, useState } from 'react'

import { authClientSettings } from '@/integrations/auth/auth-client-settings'
import { isPublicBrowserRoute } from '@/lib/auth-routing'
import { logger } from '@/lib/logger'
import { openlayerApiOrigin } from '@/orpc/client'
import { captureAuthReturnToState, storeAuthReturnTo } from '@/utils/auth-route-state'

function AuthEnforcer({ children }: PropsWithChildren) {
	const { isLoading, user } = useAuth()

	const location = useLocation()
	const isPublicRoute = isPublicBrowserRoute(location.pathname)
	const navigate = useNavigate()
	useEffect(() => {
		if (isLoading) {
			logger.debug('waiting for loading to finish')
			return
		}

		if (isPublicRoute) {
			return
		}

		if (!user) {
			const returnState = captureAuthReturnToState(location.pathname, location.search)
			storeAuthReturnTo(returnState)
			logger.info('[AuthProvider] Loading finished, user not found, redirecting to sign in', { returnState })

			navigate({ to: '/auth/signin' })
		}
	}, [user, isLoading, location.pathname, location.search, navigate, isPublicRoute])

	// Nothing auth-dependent may render before auth resolves: a page that reads a collection
	// before its shapes can sync claims the row does not exist (opening a session deep link
	// cold showed "Session Not Found" before the sign-in redirect had even started). Routes
	// that must render without a resolved session are excluded.
	const isAuthResolved = !isLoading && !!user
	if (!isAuthResolved && !isPublicRoute) {
		return <AuthBootScreen />
	}

	return children
}

/**
 * Neutral boot state held until auth resolves. It deliberately matches the sync
 * placeholder the detail pages render, so a cold deep link reads as one continuous
 * load instead of a sequence of contradictory screens.
 */
function AuthBootScreen() {
	return (
		<div className="flex h-full w-full flex-1 items-center justify-center bg-background">
			<SyncGridAnimation variant="snake" size="lg" speed={120} className="text-accent" />
		</div>
	)
}

export const AuthProvider: FC<PropsWithChildren> = ({ children }) => {
	const [settings] = useState(authClientSettings)
	return (
		<AuthClientProvider apiUrl={openlayerApiOrigin} {...settings}>
			<AuthEnforcer>{children}</AuthEnforcer>
		</AuthClientProvider>
	)
}
