import { and, eq, useLiveQuery } from '@tanstack/react-db'

import { useSync, useSyncInternal } from '@/components/providers/SyncProvider'
import { useOrgMembers } from '@/hooks/useOrgMembers'
import { useSessionEvents } from '@/hooks/useSessionEvents'
import { useSessionAccess } from '@/hooks/useSessionPermissions'

export function useSessionDetailData(sessionId: string, userId: string | undefined) {
	const { eventsCollection, sessionsCollection, approvalsCollection, queuedMessagesCollection } = useSync()
	const { syncAuthReady } = useSyncInternal()
	const { membersMap } = useOrgMembers()

	const {
		data: sessionData,
		isReady: isSessionQueryReady,
		isLoading: isSessionLoading,
	} = useLiveQuery(
		(q) => q.from({ sessions: sessionsCollection }).where(({ sessions }) => eq(sessions.id, sessionId)),
		[sessionsCollection, sessionId],
	)
	const session = sessionData?.[0]
	// Electric marks a shape ready on any error, the missing access token included, so a
	// collection that never authenticated reports ready with zero rows. Callers use this
	// flag to decide "the session does not exist", so hold it until sync can authenticate.
	const isSessionReady = isSessionQueryReady && syncAuthReady

	const {
		canCreateTaskSession: hasTaskEditPermission,
		accessLevel,
		canManageSession,
		canSendPrompt,
		canResolveApproval,
	} = useSessionAccess(session, userId)

	const eventsQuery = useLiveQuery(
		(q) => q.from({ events: eventsCollection }).where(({ events }) => eq(events.session_id, sessionId)),
		[eventsCollection, sessionId],
	)

	const approvalsQuery = useLiveQuery(
		(q) => q.from({ approvals: approvalsCollection }).where(({ approvals }) => eq(approvals.session_id, sessionId)),
		[approvalsCollection, sessionId],
	)
	const queuedMessagesQuery = useLiveQuery(
		(q) =>
			q
				.from({ queuedMessages: queuedMessagesCollection })
				.where(({ queuedMessages }) =>
					and(eq(queuedMessages.session_id, sessionId), eq(queuedMessages.status, 'pending')),
				),
		[queuedMessagesCollection, sessionId],
	)

	const conversation = useSessionEvents({
		eventsQueryData: eventsQuery.data,
		approvalsQueryData: approvalsQuery.data,
		queuedMessageUserIds: (queuedMessagesQuery.data ?? []).map((message) => message.user_id),
		membersMap,
	})

	return {
		session,
		isSessionReady,
		isSessionLoading,
		approvals: approvalsQuery.data,
		approvalsReady: approvalsQuery.isReady,
		hasTaskEditPermission,
		accessLevel,
		canManageSession,
		canSendPrompt,
		canResolveApproval,
		conversation,
	}
}

export type SessionDetailSession = NonNullable<ReturnType<typeof useSessionDetailData>['session']>
