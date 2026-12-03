import { useAuth } from '@openlayer/auth-client/react'
import { AccessTokenUnavailableError, AWAIT_TX_TIMEOUT, type CollectionHealthTracker } from '@openlayer/sync'
import { useQueryClient } from '@tanstack/react-query'
import {
	type MutableRefObject,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useSyncExternalStore,
} from 'react'

import { getAgentSlashCommandsCollection } from '@/collections/electric/agent-slash-commands'
import { getApprovalsCollection } from '@/collections/electric/approvals'
import { getArtifactCommentsCollection } from '@/collections/electric/artifact-comments'
import { getArtifactsCollection } from '@/collections/electric/artifacts'
import { getArtifactsMetadataCollection } from '@/collections/electric/artifacts-metadata'
import { getEventsCollection } from '@/collections/electric/conversation-events'
import { getDiffCommentsCollection } from '@/collections/electric/diff-comments'
import { getOnlineHostsCollection } from '@/collections/electric/online-hosts'
import { getProviderLoginRequestsCollection } from '@/collections/electric/provider-login-requests'
import { getQueuedMessagesCollection } from '@/collections/electric/queued-messages'
import { getSessionHostsCollection } from '@/collections/electric/session-hosts'
import { getSessionsCollection } from '@/collections/electric/sessions'
import { getTaskOrganizationAclsCollection } from '@/collections/electric/task-organization-acls'
import { getTaskUserAclsCollection } from '@/collections/electric/task-user-acls'
import { getTaskUserSettingsCollection } from '@/collections/electric/task-user-settings'
import { getTaskWorkspaceSetupForHostCollection } from '@/collections/electric/task-workspace-setup-for-host'
import { getTasksCollection } from '@/collections/electric/tasks'
import {
	destroyQueryApprovalsCollection,
	getQueryApprovalsCollection,
	type QueryApprovalsCollection,
} from '@/collections/query/approvals'
import {
	destroyQueryArtifactCommentsCollection,
	getQueryArtifactCommentsCollection,
	type QueryArtifactCommentsCollection,
} from '@/collections/query/artifact-comments'
import {
	destroyQueryArtifactsCollection,
	getQueryArtifactsCollection,
	type QueryArtifactsCollection,
} from '@/collections/query/artifacts'
import {
	destroyQueryArtifactsMetadataCollection,
	getQueryArtifactsMetadataCollection,
	type QueryArtifactsMetadataCollection,
} from '@/collections/query/artifacts-metadata'
import {
	destroyQueryEventsCollection,
	getQueryEventsCollection,
	type QueryEventsCollection,
} from '@/collections/query/conversation-events'
import {
	destroyQueryDiffCommentsCollection,
	getQueryDiffCommentsCollection,
	type QueryDiffCommentsCollection,
} from '@/collections/query/diff-comments'
import {
	destroyQueryOnlineHostsCollection,
	getQueryOnlineHostsCollection,
	type QueryOnlineHostsCollection,
} from '@/collections/query/online-hosts'
import {
	destroyQueryProviderLoginRequestsCollection,
	getQueryProviderLoginRequestsCollection,
	type QueryProviderLoginRequestsCollection,
} from '@/collections/query/provider-login-requests'
import {
	destroyQueryQueuedMessagesCollection,
	getQueryQueuedMessagesCollection,
	type QueryQueuedMessagesCollection,
} from '@/collections/query/queued-messages'
import {
	destroyQuerySessionHostsCollection,
	getQuerySessionHostsCollection,
	type QuerySessionHostsCollection,
} from '@/collections/query/session-hosts'
import {
	destroyQuerySessionsCollection,
	getQuerySessionsCollection,
	type QuerySessionsCollection,
} from '@/collections/query/sessions'
import {
	destroyQueryTaskOrganizationAclsCollection,
	getQueryTaskOrganizationAclsCollection,
	type QueryTaskOrganizationAclsCollection,
} from '@/collections/query/task-organization-acls'
import {
	destroyQueryTaskUserAclsCollection,
	getQueryTaskUserAclsCollection,
	type QueryTaskUserAclsCollection,
} from '@/collections/query/task-user-acls'
import {
	destroyQueryTaskUserSettingsCollection,
	getQueryTaskUserSettingsCollection,
	type QueryTaskUserSettingsCollection,
} from '@/collections/query/task-user-settings'
import {
	destroyQueryTaskWorkspaceSetupForHostCollection,
	getQueryTaskWorkspaceSetupForHostCollection,
	type QueryTaskWorkspaceSetupForHostCollection,
} from '@/collections/query/task-workspace-setup-for-host'
import {
	destroyQueryTasksCollection,
	getQueryTasksCollection,
	type QueryTasksCollection,
} from '@/collections/query/tasks'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useMountEffect } from '@/hooks/useMountEffect'
import { useOpenlayerApi } from '@/orpc/client'
import { tracker } from '@/services/tracker'

import { SyncContext, SyncInternalContext } from './SyncContext'

const QUERY_COLLECTION_CLEANUP_DELAY_MS = 1_000

function deferredDestroyQueryCollection(
	ref: MutableRefObject<unknown>,
	destroyFn: () => void,
	queryClient: {
		cancelQueries: (opts: { queryKey: string[] }) => void
		removeQueries: (opts: { queryKey: string[] }) => void
	},
	collectionName: string,
): void {
	if (!ref.current) return
	ref.current = null
	setTimeout(() => {
		destroyFn()
		queryClient.cancelQueries({ queryKey: ['sync', collectionName] })
		queryClient.removeQueries({ queryKey: ['sync', collectionName] })
	}, QUERY_COLLECTION_CLEANUP_DELAY_MS)
}

// Two contexts, so internal mode/tracker changes do not re-render every collection consumer.

export type SyncContextValue = {
	sessionsCollection: ReturnType<typeof getSessionsCollection> | ReturnType<typeof getQuerySessionsCollection>
	tasksCollection: ReturnType<typeof getTasksCollection> | ReturnType<typeof getQueryTasksCollection>
	eventsCollection: ReturnType<typeof getEventsCollection> | ReturnType<typeof getQueryEventsCollection>
	onlineHostsCollection:
		| ReturnType<typeof getOnlineHostsCollection>
		| ReturnType<typeof getQueryOnlineHostsCollection>
	/** Other users' registrations behind sessions the user can see, with display fields only. */
	sessionHostsCollection:
		| ReturnType<typeof getSessionHostsCollection>
		| ReturnType<typeof getQuerySessionHostsCollection>
	approvalsCollection: ReturnType<typeof getApprovalsCollection> | ReturnType<typeof getQueryApprovalsCollection>
	artifactCommentsCollection:
		| ReturnType<typeof getArtifactCommentsCollection>
		| ReturnType<typeof getQueryArtifactCommentsCollection>
	diffCommentsCollection:
		| ReturnType<typeof getDiffCommentsCollection>
		| ReturnType<typeof getQueryDiffCommentsCollection>
	artifactsCollection: ReturnType<typeof getArtifactsCollection> | ReturnType<typeof getQueryArtifactsCollection>
	artifactsMetadataCollection:
		| ReturnType<typeof getArtifactsMetadataCollection>
		| ReturnType<typeof getQueryArtifactsMetadataCollection>
	taskOrganizationAclsCollection:
		| ReturnType<typeof getTaskOrganizationAclsCollection>
		| ReturnType<typeof getQueryTaskOrganizationAclsCollection>
	taskUserAclsCollection:
		| ReturnType<typeof getTaskUserAclsCollection>
		| ReturnType<typeof getQueryTaskUserAclsCollection>
	taskUserSettingsCollection:
		| ReturnType<typeof getTaskUserSettingsCollection>
		| ReturnType<typeof getQueryTaskUserSettingsCollection>
	taskWorkspaceSetupForHostCollection:
		| ReturnType<typeof getTaskWorkspaceSetupForHostCollection>
		| ReturnType<typeof getQueryTaskWorkspaceSetupForHostCollection>
	queuedMessagesCollection: ReturnType<typeof getQueuedMessagesCollection> | QueryQueuedMessagesCollection
	agentSlashCommandsCollection: ReturnType<typeof getAgentSlashCommandsCollection>
	providerLoginRequestsCollection:
		| ReturnType<typeof getProviderLoginRequestsCollection>
		| ReturnType<typeof getQueryProviderLoginRequestsCollection>
}

export type ConfirmTxFn = (txId: string | number) => Promise<void>

export type SyncInternalContextValue = {
	tracker: CollectionHealthTracker
	modes: Record<string, 'electric' | 'query'>
	/**
	 * True once a signed-in user exists, so the collections can sync.
	 * Until then a collection's `isReady` means nothing and pages that would otherwise
	 * report "not found" must wait for this.
	 */
	syncAuthReady: boolean
	confirmTx: {
		sessions: ConfirmTxFn
		tasks: ConfirmTxFn
		conversationEvents: ConfirmTxFn
		approvals: ConfirmTxFn
		artifactComments: ConfirmTxFn
		diffComments: ConfirmTxFn
		artifacts: ConfirmTxFn
		artifactsMetadata: ConfirmTxFn
		taskOrganizationAcls: ConfirmTxFn
		taskUserAcls: ConfirmTxFn
		taskUserSettings: ConfirmTxFn
		workspaceSetup: ConfirmTxFn
		queuedMessages: ConfirmTxFn
		providerLoginRequests: ConfirmTxFn
	}
}

export const SyncProvider = ({ children }: { children: ReactNode }) => {
	const { authorizedFetch, user, isLoading } = useAuth()
	const queryClient = useQueryClient()
	const { client: apiClient } = useOpenlayerApi()
	const syncForceMode = useSettingsStore((s) => s.syncForceMode)
	const syncFetch = useCallback<typeof fetch>(
		(input, init) => {
			if (isLoading || !user) {
				return Promise.reject(new AccessTokenUnavailableError('Authentication is not ready'))
			}
			return authorizedFetch(input, init)
		},
		[authorizedFetch, isLoading, user],
	)

	// Suppress AccessTokenUnavailableError from showing as "Uncaught (in promise)"
	// in the console. syncFetch rejects with it until a user is signed in, and Electric's fetch backoff retries until the collection is replaced.
	useMountEffect(() => {
		const handler = (event: PromiseRejectionEvent) => {
			if (event.reason instanceof AccessTokenUnavailableError) {
				event.preventDefault()
			}
		}
		window.addEventListener('unhandledrejection', handler)
		return () => window.removeEventListener('unhandledrejection', handler)
	})

	useEffect(() => {
		tracker.forceAllMode(syncForceMode)
	}, [syncForceMode])

	useEffect(() => {
		if (user?.id) {
			void queryClient.resetQueries()
		}
	}, [user?.id])

	const modes = useSyncExternalStore(
		(callback) => tracker.onChange((_name, _mode) => callback()),
		() => tracker.getAllModes(),
	)

	const sessionsElectric = useMemo(() => {
		return getSessionsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const onlineHostsElectric = useMemo(() => {
		return getOnlineHostsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const sessionHostsElectric = useMemo(() => {
		return getSessionHostsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const agentSlashCommandsElectric = useMemo(() => {
		return getAgentSlashCommandsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const tasksElectric = useMemo(() => {
		return getTasksCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const eventsElectric = useMemo(() => {
		return getEventsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const approvalsElectric = useMemo(() => {
		return getApprovalsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const artifactCommentsElectric = useMemo(() => {
		return getArtifactCommentsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const diffCommentsElectric = useMemo(() => {
		return getDiffCommentsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const artifactsElectric = useMemo(() => {
		return getArtifactsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const artifactsMetadataElectric = useMemo(() => {
		return getArtifactsMetadataCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const taskOrganizationAclsElectric = useMemo(() => {
		return getTaskOrganizationAclsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const taskUserAclsElectric = useMemo(() => {
		return getTaskUserAclsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const taskUserSettingsElectric = useMemo(() => {
		return getTaskUserSettingsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const taskWorkspaceSetupForHostElectric = useMemo(() => {
		return getTaskWorkspaceSetupForHostCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const queuedMessagesElectric = useMemo(() => {
		return getQueuedMessagesCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const providerLoginRequestsElectric = useMemo(() => {
		return getProviderLoginRequestsCollection(user?.id ?? null, syncFetch, isLoading, tracker)
	}, [user?.id, syncFetch, isLoading])

	const sessionsQueryRef = useRef<QuerySessionsCollection | null>(null)
	const onlineHostsQueryRef = useRef<QueryOnlineHostsCollection | null>(null)
	const sessionHostsQueryRef = useRef<QuerySessionHostsCollection | null>(null)
	const tasksQueryRef = useRef<QueryTasksCollection | null>(null)
	const eventsQueryRef = useRef<QueryEventsCollection | null>(null)
	const approvalsQueryRef = useRef<QueryApprovalsCollection | null>(null)
	const artifactCommentsQueryRef = useRef<QueryArtifactCommentsCollection | null>(null)
	const diffCommentsQueryRef = useRef<QueryDiffCommentsCollection | null>(null)
	const artifactsQueryRef = useRef<QueryArtifactsCollection | null>(null)
	const artifactsMetadataQueryRef = useRef<QueryArtifactsMetadataCollection | null>(null)
	const taskOrganizationAclsQueryRef = useRef<QueryTaskOrganizationAclsCollection | null>(null)
	const taskUserAclsQueryRef = useRef<QueryTaskUserAclsCollection | null>(null)
	const taskUserSettingsQueryRef = useRef<QueryTaskUserSettingsCollection | null>(null)
	const taskWorkspaceSetupForHostQueryRef = useRef<QueryTaskWorkspaceSetupForHostCollection | null>(null)
	const queuedMessagesQueryRef = useRef<QueryQueuedMessagesCollection | null>(null)
	const providerLoginRequestsQueryRef = useRef<QueryProviderLoginRequestsCollection | null>(null)

	const userId = user?.id ?? null
	const syncAuthReady = !isLoading && userId !== null

	useEffect(() => {
		const ensureQueryCollection = (collectionName: string) => {
			if (!syncAuthReady) return
			switch (collectionName) {
				case 'sessions':
					if (!sessionsQueryRef.current) {
						sessionsQueryRef.current = getQuerySessionsCollection(userId, apiClient, tracker, queryClient)
					}
					break
				case 'onlineHosts':
					if (!onlineHostsQueryRef.current) {
						onlineHostsQueryRef.current = getQueryOnlineHostsCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'sessionHosts':
					if (!sessionHostsQueryRef.current) {
						sessionHostsQueryRef.current = getQuerySessionHostsCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'tasks':
					if (!tasksQueryRef.current) {
						tasksQueryRef.current = getQueryTasksCollection(userId, apiClient, tracker, queryClient)
					}
					break
				case 'conversationEvents':
					if (!eventsQueryRef.current) {
						eventsQueryRef.current = getQueryEventsCollection(userId, apiClient, tracker, queryClient)
					}
					break
				case 'approvals':
					if (!approvalsQueryRef.current) {
						approvalsQueryRef.current = getQueryApprovalsCollection(userId, apiClient, tracker, queryClient)
					}
					break
				case 'artifactComments':
					if (!artifactCommentsQueryRef.current) {
						artifactCommentsQueryRef.current = getQueryArtifactCommentsCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'diffComments':
					if (!diffCommentsQueryRef.current) {
						diffCommentsQueryRef.current = getQueryDiffCommentsCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'artifacts':
					if (!artifactsQueryRef.current) {
						artifactsQueryRef.current = getQueryArtifactsCollection(userId, apiClient, tracker, queryClient)
					}
					break
				case 'artifactsMetadata':
					if (!artifactsMetadataQueryRef.current) {
						artifactsMetadataQueryRef.current = getQueryArtifactsMetadataCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'taskOrganizationAcls':
					if (!taskOrganizationAclsQueryRef.current) {
						taskOrganizationAclsQueryRef.current = getQueryTaskOrganizationAclsCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'taskUserAcls':
					if (!taskUserAclsQueryRef.current) {
						taskUserAclsQueryRef.current = getQueryTaskUserAclsCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'taskUserSettings':
					if (!taskUserSettingsQueryRef.current) {
						taskUserSettingsQueryRef.current = getQueryTaskUserSettingsCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'workspaceSetup':
					if (!taskWorkspaceSetupForHostQueryRef.current) {
						taskWorkspaceSetupForHostQueryRef.current = getQueryTaskWorkspaceSetupForHostCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'queuedMessages':
					if (!queuedMessagesQueryRef.current) {
						queuedMessagesQueryRef.current = getQueryQueuedMessagesCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
				case 'providerLoginRequests':
					if (!providerLoginRequestsQueryRef.current) {
						providerLoginRequestsQueryRef.current = getQueryProviderLoginRequestsCollection(
							userId,
							apiClient,
							tracker,
							queryClient,
						)
					}
					break
			}
		}

		const destroyQueryCollection = (collectionName: string) => {
			switch (collectionName) {
				case 'sessions':
					deferredDestroyQueryCollection(
						sessionsQueryRef,
						() => destroyQuerySessionsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'onlineHosts':
					deferredDestroyQueryCollection(
						onlineHostsQueryRef,
						() => destroyQueryOnlineHostsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'sessionHosts':
					deferredDestroyQueryCollection(
						sessionHostsQueryRef,
						() => destroyQuerySessionHostsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'tasks':
					deferredDestroyQueryCollection(
						tasksQueryRef,
						() => destroyQueryTasksCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'conversationEvents':
					deferredDestroyQueryCollection(
						eventsQueryRef,
						() => destroyQueryEventsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'approvals':
					deferredDestroyQueryCollection(
						approvalsQueryRef,
						() => destroyQueryApprovalsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'artifactComments':
					deferredDestroyQueryCollection(
						artifactCommentsQueryRef,
						() => destroyQueryArtifactCommentsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'diffComments':
					deferredDestroyQueryCollection(
						diffCommentsQueryRef,
						() => destroyQueryDiffCommentsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'artifacts':
					deferredDestroyQueryCollection(
						artifactsQueryRef,
						() => destroyQueryArtifactsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'artifactsMetadata':
					deferredDestroyQueryCollection(
						artifactsMetadataQueryRef,
						() => destroyQueryArtifactsMetadataCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'taskOrganizationAcls':
					deferredDestroyQueryCollection(
						taskOrganizationAclsQueryRef,
						() => destroyQueryTaskOrganizationAclsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'taskUserAcls':
					deferredDestroyQueryCollection(
						taskUserAclsQueryRef,
						() => destroyQueryTaskUserAclsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'taskUserSettings':
					deferredDestroyQueryCollection(
						taskUserSettingsQueryRef,
						() => destroyQueryTaskUserSettingsCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'workspaceSetup':
					deferredDestroyQueryCollection(
						taskWorkspaceSetupForHostQueryRef,
						() => destroyQueryTaskWorkspaceSetupForHostCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'queuedMessages':
					deferredDestroyQueryCollection(
						queuedMessagesQueryRef,
						() => destroyQueryQueuedMessagesCollection(userId),
						queryClient,
						collectionName,
					)
					break
				case 'providerLoginRequests':
					deferredDestroyQueryCollection(
						providerLoginRequestsQueryRef,
						() => destroyQueryProviderLoginRequestsCollection(userId),
						queryClient,
						collectionName,
					)
					break
			}
		}

		const currentModes = tracker.getAllModes()
		for (const [collectionName, currentMode] of Object.entries(currentModes)) {
			if (currentMode === 'query') {
				ensureQueryCollection(collectionName)
			}
		}

		const unsubscribeModeListener = tracker.onChange((collectionName, newMode) => {
			if (newMode === 'query') {
				ensureQueryCollection(collectionName)
			} else {
				destroyQueryCollection(collectionName)
			}
		})

		return () => {
			unsubscribeModeListener()
			for (const collectionName of Object.keys(currentModes)) {
				destroyQueryCollection(collectionName)
			}
		}
	}, [userId, apiClient, queryClient, syncAuthReady])

	// iOS Safari suspends backgrounded tabs and freezes React Query poll timers, so a degraded
	// (query-mode) collection stays stale after the user returns until its next poll fires.
	// Electric-mode collections recover through ShapeStream's infinite backoff; re-creating a
	// ShapeStream here is the CORE-1326 failure mode.
	useMountEffect(() => {
		// Names key the `['sync', collectionName]` queryKey prefix, so they must match the tracker collection names.
		const refetchers: Array<[string, () => Promise<unknown> | undefined]> = [
			['sessions', () => sessionsQueryRef.current?.utils.refetch()],
			['onlineHosts', () => onlineHostsQueryRef.current?.utils.refetch()],
			['sessionHosts', () => sessionHostsQueryRef.current?.utils.refetch()],
			['tasks', () => tasksQueryRef.current?.utils.refetch()],
			['conversationEvents', () => eventsQueryRef.current?.utils.refetch()],
			['approvals', () => approvalsQueryRef.current?.utils.refetch()],
			['artifactComments', () => artifactCommentsQueryRef.current?.utils.refetch()],
			['diffComments', () => diffCommentsQueryRef.current?.utils.refetch()],
			['artifacts', () => artifactsQueryRef.current?.utils.refetch()],
			['artifactsMetadata', () => artifactsMetadataQueryRef.current?.utils.refetch()],
			['taskOrganizationAcls', () => taskOrganizationAclsQueryRef.current?.utils.refetch()],
			['taskUserAcls', () => taskUserAclsQueryRef.current?.utils.refetch()],
			['taskUserSettings', () => taskUserSettingsQueryRef.current?.utils.refetch()],
			['workspaceSetup', () => taskWorkspaceSetupForHostQueryRef.current?.utils.refetch()],
			['queuedMessages', () => queuedMessagesQueryRef.current?.utils.refetch()],
			['providerLoginRequests', () => providerLoginRequestsQueryRef.current?.utils.refetch()],
		]

		// `online` and `visibilitychange`→visible typically fire together on device wake — nudge once.
		let lastNudgeAt = 0
		const NUDGE_DEBOUNCE_MS = 2000

		const refetchDegradedCollections = (trigger: 'online' | 'visibilitychange'): void => {
			const now = Date.now()
			if (now - lastNudgeAt < NUDGE_DEBOUNCE_MS) return
			lastNudgeAt = now

			const nudged: string[] = []
			for (const [collectionName, refetch] of refetchers) {
				// Never nudge a collection whose query is already fetching. utils.refetch() defaults to
				// cancelRefetch: true, so an unguarded nudge would silently cancel an in-flight scheduled
				// poll or — worse — a confirmTx refetch, letting confirmTx resolve against stale cached
				// data. An in-flight fetch is already doing exactly what the nudge wants.
				if (queryClient.isFetching({ queryKey: ['sync', collectionName] }) > 0) continue
				// Swallow rejections: a failed refetch records a query error on the tracker via the
				// collection's own onError, and must not surface as an unhandled promise rejection.
				const result = refetch()
				if (result) {
					nudged.push(collectionName)
					result.catch(() => undefined)
				}
			}
			if (nudged.length > 0) {
				console.debug('[SyncProvider] recovery nudge', { trigger, nudged })
			}
		}

		const handleOnline = () => refetchDegradedCollections('online')
		const handleVisibilityChange = () => {
			if (document.visibilityState === 'visible') refetchDegradedCollections('visibilitychange')
		}

		window.addEventListener('online', handleOnline)
		document.addEventListener('visibilitychange', handleVisibilityChange)
		return () => {
			window.removeEventListener('online', handleOnline)
			document.removeEventListener('visibilitychange', handleVisibilityChange)
		}
	})

	// Refs are populated synchronously in the tracker.onChange callback before React re-renders.
	const sessionsCollection =
		modes.sessions === 'query' ? (sessionsQueryRef.current ?? sessionsElectric) : sessionsElectric
	const onlineHostsCollection =
		modes.onlineHosts === 'query' ? (onlineHostsQueryRef.current ?? onlineHostsElectric) : onlineHostsElectric
	const sessionHostsCollection =
		modes.sessionHosts === 'query' ? (sessionHostsQueryRef.current ?? sessionHostsElectric) : sessionHostsElectric
	const tasksCollection = modes.tasks === 'query' ? (tasksQueryRef.current ?? tasksElectric) : tasksElectric
	const eventsCollection =
		modes.conversationEvents === 'query' ? (eventsQueryRef.current ?? eventsElectric) : eventsElectric
	const artifactsCollection =
		modes.artifacts === 'query' ? (artifactsQueryRef.current ?? artifactsElectric) : artifactsElectric
	const approvalsCollection =
		modes.approvals === 'query' ? (approvalsQueryRef.current ?? approvalsElectric) : approvalsElectric
	const artifactCommentsCollection =
		modes.artifactComments === 'query'
			? (artifactCommentsQueryRef.current ?? artifactCommentsElectric)
			: artifactCommentsElectric
	const diffCommentsCollection =
		modes.diffComments === 'query' ? (diffCommentsQueryRef.current ?? diffCommentsElectric) : diffCommentsElectric
	const artifactsMetadataCollection =
		modes.artifactsMetadata === 'query'
			? (artifactsMetadataQueryRef.current ?? artifactsMetadataElectric)
			: artifactsMetadataElectric
	const taskOrganizationAclsCollection =
		modes.taskOrganizationAcls === 'query'
			? (taskOrganizationAclsQueryRef.current ?? taskOrganizationAclsElectric)
			: taskOrganizationAclsElectric
	const taskUserAclsCollection =
		modes.taskUserAcls === 'query' ? (taskUserAclsQueryRef.current ?? taskUserAclsElectric) : taskUserAclsElectric
	const taskUserSettingsCollection =
		modes.taskUserSettings === 'query'
			? (taskUserSettingsQueryRef.current ?? taskUserSettingsElectric)
			: taskUserSettingsElectric
	const taskWorkspaceSetupForHostCollection =
		modes.workspaceSetup === 'query'
			? (taskWorkspaceSetupForHostQueryRef.current ?? taskWorkspaceSetupForHostElectric)
			: taskWorkspaceSetupForHostElectric

	const queuedMessagesCollection =
		modes.queuedMessages === 'query'
			? (queuedMessagesQueryRef.current ?? queuedMessagesElectric)
			: queuedMessagesElectric
	const providerLoginRequestsCollection =
		modes.providerLoginRequests === 'query'
			? // eslint-disable-next-line react-hooks-js/refs
				(providerLoginRequestsQueryRef.current ?? providerLoginRequestsElectric)
			: providerLoginRequestsElectric

	const confirmTx = useMemo(
		() => ({
			sessions: async (txId: string | number): Promise<void> => {
				if (modes.sessions === 'query' && sessionsQueryRef.current) {
					await sessionsQueryRef.current.utils.refetch()
				} else {
					await sessionsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			tasks: async (txId: string | number): Promise<void> => {
				if (modes.tasks === 'query' && tasksQueryRef.current) {
					await tasksQueryRef.current.utils.refetch()
				} else {
					await tasksElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			conversationEvents: async (txId: string | number): Promise<void> => {
				if (modes.conversationEvents === 'query' && eventsQueryRef.current) {
					await eventsQueryRef.current.utils.refetch()
				} else {
					await eventsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			approvals: async (txId: string | number): Promise<void> => {
				if (modes.approvals === 'query' && approvalsQueryRef.current) {
					await approvalsQueryRef.current.utils.refetch()
				} else {
					await approvalsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			artifactComments: async (txId: string | number): Promise<void> => {
				if (modes.artifactComments === 'query' && artifactCommentsQueryRef.current) {
					await artifactCommentsQueryRef.current.utils.refetch()
				} else {
					await artifactCommentsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			diffComments: async (txId: string | number): Promise<void> => {
				if (modes.diffComments === 'query' && diffCommentsQueryRef.current) {
					await diffCommentsQueryRef.current.utils.refetch()
				} else {
					await diffCommentsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			artifacts: async (txId: string | number): Promise<void> => {
				if (modes.artifacts === 'query' && artifactsQueryRef.current) {
					await artifactsQueryRef.current.utils.refetch()
				} else {
					await artifactsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			artifactsMetadata: async (txId: string | number): Promise<void> => {
				if (modes.artifactsMetadata === 'query' && artifactsMetadataQueryRef.current) {
					await artifactsMetadataQueryRef.current.utils.refetch()
				} else {
					await artifactsMetadataElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			taskOrganizationAcls: async (txId: string | number): Promise<void> => {
				if (modes.taskOrganizationAcls === 'query' && taskOrganizationAclsQueryRef.current) {
					await taskOrganizationAclsQueryRef.current.utils.refetch()
				} else {
					await taskOrganizationAclsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			taskUserAcls: async (txId: string | number): Promise<void> => {
				if (modes.taskUserAcls === 'query' && taskUserAclsQueryRef.current) {
					await taskUserAclsQueryRef.current.utils.refetch()
				} else {
					await taskUserAclsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			taskUserSettings: async (txId: string | number): Promise<void> => {
				if (modes.taskUserSettings === 'query' && taskUserSettingsQueryRef.current) {
					await taskUserSettingsQueryRef.current.utils.refetch()
				} else {
					await taskUserSettingsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			workspaceSetup: async (txId: string | number): Promise<void> => {
				if (modes.workspaceSetup === 'query' && taskWorkspaceSetupForHostQueryRef.current) {
					await taskWorkspaceSetupForHostQueryRef.current.utils.refetch()
				} else {
					await taskWorkspaceSetupForHostElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			queuedMessages: async (txId: string | number): Promise<void> => {
				if (modes.queuedMessages === 'query' && queuedMessagesQueryRef.current) {
					await queuedMessagesQueryRef.current.utils.refetch()
				} else {
					await queuedMessagesElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
			providerLoginRequests: async (txId: string | number): Promise<void> => {
				if (modes.providerLoginRequests === 'query' && providerLoginRequestsQueryRef.current) {
					await providerLoginRequestsQueryRef.current.utils.refetch()
				} else {
					await providerLoginRequestsElectric.utils.awaitTxId(Number(txId), AWAIT_TX_TIMEOUT)
				}
			},
		}),
		[
			modes.sessions,
			modes.tasks,
			modes.conversationEvents,
			modes.approvals,
			modes.artifactComments,
			modes.diffComments,
			modes.artifacts,
			modes.artifactsMetadata,
			modes.taskOrganizationAcls,
			modes.taskUserAcls,
			modes.taskUserSettings,
			modes.workspaceSetup,
			modes.queuedMessages,
			modes.providerLoginRequests,
			sessionsElectric,
			tasksElectric,
			eventsElectric,
			approvalsElectric,
			artifactCommentsElectric,
			diffCommentsElectric,
			artifactsElectric,
			artifactsMetadataElectric,
			taskOrganizationAclsElectric,
			taskUserAclsElectric,
			taskUserSettingsElectric,
			taskWorkspaceSetupForHostElectric,
			queuedMessagesElectric,
			providerLoginRequestsElectric,
		],
	)

	return (
		<SyncInternalContext.Provider value={{ tracker, modes, syncAuthReady, confirmTx }}>
			<SyncContext.Provider
				value={{
					sessionsCollection,
					tasksCollection,
					eventsCollection,
					onlineHostsCollection,
					sessionHostsCollection,
					approvalsCollection,
					artifactCommentsCollection,
					diffCommentsCollection,
					artifactsCollection,
					artifactsMetadataCollection,
					taskOrganizationAclsCollection,
					taskUserAclsCollection,
					taskUserSettingsCollection,
					taskWorkspaceSetupForHostCollection,
					queuedMessagesCollection,
					agentSlashCommandsCollection: agentSlashCommandsElectric,
					providerLoginRequestsCollection,
				}}
			>
				{children}
			</SyncContext.Provider>
		</SyncInternalContext.Provider>
	)
}

export const useSync = () => {
	const context = use(SyncContext)
	if (!context) throw new Error('useSync must be used within a SyncProvider')
	return context
}

export const useSyncInternal = () => {
	const context = use(SyncInternalContext)
	if (!context) throw new Error('useSyncInternal must be used within a SyncProvider')
	return context
}
