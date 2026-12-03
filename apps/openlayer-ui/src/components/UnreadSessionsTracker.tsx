import { useAuth } from '@openlayer/auth-client/react'
import { useParams } from '@tanstack/react-router'
import { useEffect } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { useUnreadStore } from '@/hooks/stores/unreadStore'
import { logger } from '@/lib/logger'
import { type SessionChangeMessage, shouldMarkSessionUnread } from '@/lib/shouldMarkSessionUnread'

export function UnreadSessionsTracker() {
	const { sessionsCollection } = useSync()
	const params = useParams({ strict: false })
	const { user } = useAuth()

	const currentSessionId = 'sessionId' in params ? (params.sessionId as string) : null

	useEffect(() => {
		const subscription = sessionsCollection.subscribeChanges(
			(changes) => {
				for (const change of changes as SessionChangeMessage[]) {
					if (!shouldMarkSessionUnread(change, currentSessionId, user?.id)) continue

					const sessionId = change.value.id
					logger.debug({ sessionId, status: change.value.status }, 'Marking session unread')
					useUnreadStore.getState().markUnread(sessionId)
				}
			},
			{ includeInitialState: false },
		)

		return () => {
			subscription.unsubscribe()
		}
	}, [sessionsCollection, currentSessionId, user?.id])

	return null
}
