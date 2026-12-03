import type { LoginFailure } from '@openlayer/auth-client'
import { useAuth } from '@openlayer/auth-client/react'
import { NoMembershipScreen } from '@openlayer/ui/administration/NoMembershipScreen'
import { Button } from '@openlayer/ui/components/button'
import { SyncGridAnimation } from '@openlayer/ui/components/sync-grid-animation'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'

import { useMountEffect } from '@/hooks/useMountEffect'
import { isNoSecretStorageError } from '@/integrations/tauri/sign-in'
import { logger } from '@/lib/logger'
import { consumeAuthReturnTo, markSignInCompleted } from '@/utils/auth-route-state'

export const Route = createFileRoute('/_app/auth/callback')({
	component: CallbackPage,
})

type CallbackFailure = LoginFailure | 'unavailable' | 'no_secret_storage'

const FAILURE_MESSAGES: Record<Exclude<CallbackFailure, 'not_a_member'>, string> = {
	state_mismatch: 'This sign-in was started in another window or has already been used. Sign in again.',
	no_account: 'No account exists for this sign-in. Ask an administrator of your organization for an invitation.',
	user_disabled: 'This account is disabled. Ask an administrator of your organization to restore it.',
	invalid_grant: 'This sign-in expired or has already been used. Sign in again.',
	access_denied: 'Sign-in was cancelled.',
	expired: 'This sign-in expired. Sign in again.',
	unavailable: 'Sign-in is unavailable right now. Try again in a moment.',
	no_secret_storage: 'Could not save your sign-in. This device has no keyring service. Install one, then try again.',
}

function CallbackPage() {
	const { completeSignIn, signIn } = useAuth()
	const navigate = useNavigate()
	const [failure, setFailure] = useState<CallbackFailure | null>(null)
	const started = useRef(false)

	const reportUnavailable = (action: string) => (error: unknown) => {
		logger.error(`[AuthCallback] ${action} failed:`, error)
		setFailure(isNoSecretStorageError(error) ? 'no_secret_storage' : 'unavailable')
	}

	useMountEffect(() => {
		// StrictMode runs mount effects twice, and a pending sign-in can be completed only once.
		if (started.current) return
		started.current = true
		void completeSignIn(window.location.href).then((result) => {
			if (!result.ok) {
				logger.info('[AuthCallback] Sign-in refused', { reason: result.reason })
				setFailure(result.reason)
				return
			}
			markSignInCompleted()
			if (result.returnTo) {
				void navigate({ href: result.returnTo, replace: true })
				return
			}
			const stored = consumeAuthReturnTo()
			void navigate(
				stored
					? ({ to: stored.pathname, search: stored.search, replace: true } as never)
					: { to: '/', replace: true },
			)
		}, reportUnavailable('completeSignIn'))
	})

	const handleTryAgain = () => {
		setFailure(null)
		void signIn().catch(reportUnavailable('signIn'))
	}

	if (failure === 'not_a_member') {
		return <NoMembershipScreen onSignOut={() => void navigate({ to: '/auth/signout' })} />
	}

	return (
		<div className="flex h-screen items-center justify-center bg-background">
			<div className="text-center max-w-md px-4">
				{failure ? (
					<div className="space-y-4">
						<p className="text-destructive">{FAILURE_MESSAGES[failure]}</p>
						<Button variant="secondary" onClick={handleTryAgain}>
							Try again
						</Button>
					</div>
				) : (
					<>
						<SyncGridAnimation variant="snake" speed={120} className="mx-auto w-8 text-primary" />
						<p className="mt-4 text-muted-foreground">Signing in…</p>
					</>
				)}
			</div>
		</div>
	)
}
