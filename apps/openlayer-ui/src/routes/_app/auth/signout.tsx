import { useAuth } from '@openlayer/auth-client/react'
import { Button } from '@openlayer/ui/components/button'
import { SyncGridAnimation } from '@openlayer/ui/components/sync-grid-animation'
import { createFileRoute } from '@tanstack/react-router'
import { useRef, useState } from 'react'

import { useMountEffect } from '@/hooks/useMountEffect'
import { logger } from '@/lib/logger'

export const Route = createFileRoute('/_app/auth/signout')({
	component: SignoutPage,
})

type SignoutState = 'signing_out' | 'signed_out' | 'failed'

/**
 * Every sign-out ends here. The route is public, so the auth enforcer does not send the signed-out
 * page to sign-in, whose automatic sign-in would race the identity provider's logout redirect.
 */
function SignoutPage() {
	const { signOut, signIn } = useAuth()
	const [state, setState] = useState<SignoutState>('signing_out')
	const [signInFailed, setSignInFailed] = useState(false)
	const started = useRef(false)

	const endSession = () => {
		setState('signing_out')
		void signOut().then(
			() => setState('signed_out'),
			(error: unknown) => {
				logger.error('[Signout] Failed to sign out:', error)
				setState('failed')
			},
		)
	}

	useMountEffect(() => {
		// StrictMode runs mount effects twice; one sign-out is enough.
		if (started.current) return
		started.current = true
		endSession()
	})

	const startSignIn = () => {
		setSignInFailed(false)
		void signIn().catch((error: unknown) => {
			logger.error('[Signout] Failed to start sign-in:', error)
			setSignInFailed(true)
		})
	}

	return (
		<div className="flex h-screen items-center justify-center bg-background">
			<div className="text-center max-w-md px-4">
				{state === 'signing_out' && (
					<>
						<SyncGridAnimation variant="snake" speed={120} className="mx-auto w-8 text-primary" />
						<p className="mt-4 text-muted-foreground">Signing out…</p>
					</>
				)}
				{state === 'failed' && (
					<div className="space-y-4">
						<p className="text-destructive">Could not sign out.</p>
						<Button variant="secondary" onClick={endSession}>
							Try again
						</Button>
					</div>
				)}
				{state === 'signed_out' && (
					<div className="space-y-4">
						<p className="text-muted-foreground">
							You are signed out. The daemons started from this session will stop.
						</p>
						{signInFailed && <p className="text-destructive">Could not open sign-in.</p>}
						<Button variant="secondary" onClick={startSignIn}>
							Sign in
						</Button>
					</div>
				)}
			</div>
		</div>
	)
}
