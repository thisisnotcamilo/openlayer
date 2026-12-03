import { useAuth } from '@openlayer/auth-client/react'
import { Button } from '@openlayer/ui/components/button'
import { SyncGridAnimation } from '@openlayer/ui/components/sync-grid-animation'
import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'

import { logger } from '@/lib/logger'
import { isTauri } from '@/lib/utils'
import { hasCompletedSignIn } from '@/utils/auth-route-state'

/**
 * An e2e build waits for a click. Opening the system browser on its own would let the browser's
 * saved identity-provider login sign the test app in to a real account with no one watching.
 */
const SIGNS_IN_AUTOMATICALLY = import.meta.env.VITE_PUBLIC_E2E !== '1'

export const Route = createFileRoute('/_app/auth/signin')({
	component: SigninPage,
})

function SigninPage() {
	const { signIn, isLoading } = useAuth()
	// A tab that lands here after a completed sign-in holds a session the API refused, and starting the
	// next sign-in on its own would loop through the identity provider. Every other visit starts one,
	// a return from the identity provider before it finished included.
	const [signsInAutomatically] = useState(() => SIGNS_IN_AUTOMATICALLY && !hasCompletedSignIn())
	const [isRedirecting, setIsRedirecting] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const autoSignInStarted = useRef(false)

	const startSignIn = () => {
		setIsRedirecting(true)
		logger.info('[Signin] Signing in...')
		signIn().catch((err) => {
			logger.error('[Signin] Failed to sign in:', err)
			setError('Could not open sign-in.')
			setIsRedirecting(false)
		})
	}

	useEffect(() => {
		// StrictMode runs effects twice, and a second start replaces the first one's pending login.
		if (!signsInAutomatically || isLoading || autoSignInStarted.current) return
		autoSignInStarted.current = true
		startSignIn()
	}, [signsInAutomatically, isLoading])

	useEffect(() => {
		// Going back from the identity provider can restore this page from the back/forward cache,
		// frozen mid-redirect with no sign-in in flight.
		const resume = (event: PageTransitionEvent) => {
			if (!event.persisted) return
			if (signsInAutomatically) startSignIn()
			else setIsRedirecting(false)
		}
		window.addEventListener('pageshow', resume)
		return () => window.removeEventListener('pageshow', resume)
	}, [signsInAutomatically])

	const handleTryAgain = () => {
		setError(null)
		startSignIn()
	}

	return (
		<div className="flex h-screen items-center justify-center bg-background">
			<div className="text-center max-w-md px-4">
				{error ? (
					<div className="space-y-4">
						<p className="text-destructive">{error}</p>
						<Button variant="secondary" onClick={handleTryAgain}>
							Try again
						</Button>
					</div>
				) : !signsInAutomatically && !isRedirecting ? (
					<Button type="button" onClick={startSignIn}>
						Sign in
					</Button>
				) : (
					<>
						<SyncGridAnimation variant="snake" speed={120} className="mx-auto w-8 text-primary" />
						<p className="mt-4 text-muted-foreground">
							{isTauri() ? 'Opening browser for sign in…' : 'Redirecting to sign in…'}{' '}
						</p>
						<Button variant="secondary" className="mt-4" type="button" onClick={handleTryAgain}>
							Try again
						</Button>
					</>
				)}
			</div>
		</div>
	)
}
