import { and, createLiveQueryCollection, eq } from '@tanstack/react-db'

import { getApprovalsCollection } from '@/collections/electric/approvals'
import { getEventsCollection } from '@/collections/electric/conversation-events'
import { getSessionsCollection } from '@/collections/electric/sessions'

import { tracker } from './tracker'

export interface PreloadServiceDeps {
	userId: string
	fetchClient: typeof fetch
}

const PRELOAD_GC_TIME_MS = 5_000

export function createPreloadService(deps: PreloadServiceDeps) {
	const { userId, fetchClient } = deps

	const activeCollections = new Map<
		string,
		{ collection: ReturnType<typeof createLiveQueryCollection>; timeoutId: ReturnType<typeof setTimeout> }
	>()

	function getOrCreateCollection(key: string, factory: () => ReturnType<typeof createLiveQueryCollection>): boolean {
		if (activeCollections.has(key)) {
			return false
		}

		const collection = factory()

		// IMPORTANT: startSync: true does NOT count as a subscriber, so the collection's
		// internal gcTime timer will NEVER start (it only starts when a subscriber unsubscribes).
		// We must explicitly call collection.cleanup() to release resources.
		const timeoutId = setTimeout(() => {
			void collection.cleanup()
			activeCollections.delete(key)
		}, PRELOAD_GC_TIME_MS)

		activeCollections.set(key, { collection, timeoutId })

		return true
	}

	return {
		preloadTaskDetail: (taskId: string, isArchived?: boolean) => {
			if (isArchived) {
				return
			}
			const key = `sessions:task:${taskId}`

			getOrCreateCollection(key, () => {
				const sessionsCollection = getSessionsCollection(userId, fetchClient, false, tracker)
				return createLiveQueryCollection({
					query: (q) =>
						q
							.from({ sessions: sessionsCollection })
							.where(({ sessions }) => and(eq(sessions.task_id, taskId), eq(sessions.archived, false))),
					startSync: true,
					gcTime: PRELOAD_GC_TIME_MS,
				})
			})
		},

		preloadSessionDetail: (sessionId: string, isArchived?: boolean) => {
			if (isArchived) {
				return
			}
			const eventsKey = `events:session:${sessionId}`
			const approvalsKey = `approvals:session:${sessionId}`

			getOrCreateCollection(eventsKey, () => {
				const eventsCollection = getEventsCollection(userId, fetchClient, false, tracker)
				return createLiveQueryCollection({
					query: (q) =>
						q.from({ events: eventsCollection }).where(({ events }) => eq(events.session_id, sessionId)),
					startSync: true,
					gcTime: PRELOAD_GC_TIME_MS,
				})
			})

			getOrCreateCollection(approvalsKey, () => {
				const approvalsCollection = getApprovalsCollection(userId, fetchClient, false, tracker)
				return createLiveQueryCollection({
					query: (q) =>
						q
							.from({ approvals: approvalsCollection })
							.where(({ approvals }) => eq(approvals.session_id, sessionId)),
					startSync: true,
					gcTime: PRELOAD_GC_TIME_MS,
				})
			})
		},
	}
}

export type PreloadService = ReturnType<typeof createPreloadService>
