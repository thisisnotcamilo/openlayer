import { useRouter } from '@tanstack/react-router'
import { useCallback } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { useFocusStore } from '@/hooks/stores/focusStore'
import { useSidebarStore } from '@/hooks/stores/sidebarStore'

/**
 * The callback reads the route and the session's `task_id` synchronously at
 * call time rather than from render-time hooks or live queries. Closing over a
 * `useLiveQuery` result races: focus lands before the query resolves and
 * nothing gets seeded.
 */
export function useFocusSidebarFromRoute() {
	const router = useRouter()
	const { sessionsCollection } = useSync()

	return useCallback(() => {
		const { focusSidebar, setFocusedSidebarItem } = useFocusStore.getState()
		const { expandTask } = useSidebarStore.getState()

		focusSidebar()

		const matches = router.state.matches
		const sessionId = matches.find((m) => m.routeId === '/_app/sessions/$sessionId')?.params.sessionId as
			| string
			| undefined
		const taskId = matches.find((m) => m.routeId === '/_app/tasks/$taskId')?.params.taskId as string | undefined

		if (sessionId) {
			const sessionTaskId = sessionsCollection.state.get(sessionId)?.task_id
			if (sessionTaskId) {
				setFocusedSidebarItem({ type: 'session', id: sessionId, taskId: sessionTaskId })
				expandTask(sessionTaskId)
			} else {
				setFocusedSidebarItem({ type: 'standalone-session', id: sessionId })
			}
		} else if (taskId) {
			setFocusedSidebarItem({ type: 'task', id: taskId })
			expandTask(taskId)
		}
	}, [router, sessionsCollection])
}
