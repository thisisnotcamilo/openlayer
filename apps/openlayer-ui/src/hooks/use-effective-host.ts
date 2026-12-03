import { useAuth } from '@openlayer/auth-client/react'
import type { OnlineHost } from '@openlayer/db/tables/online-hosts'
import { eq, useLiveQuery } from '@tanstack/react-db'
import { useLocalStorage } from '@uidotdev/usehooks'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { isLocalDaemonStarting, useLocalDaemonLaunchStore } from '@/hooks/stores/localDaemonLaunchStore'
import { useNewTaskFormStore } from '@/hooks/stores/newTaskFormStore'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useLocalHostIdState } from '@/hooks/use-colocated'
import { isAttachedSessionsOnly } from '@/lib/daemon-version'
import { useHostStatsClock } from '@/lib/host-stats'
import { getHostStatus } from '@/lib/host-status'

interface EffectiveHost {
	host_id: string
	user_id: string
	host_name: string | null
}

export interface UseEffectiveHostResult {
	isReady: boolean
	availableHosts: EffectiveHost[]
	hasHosts: boolean
	hostId: string
	preferredHostId: string
	isColocated: boolean
	localHostId: string | null
	isRemoteHost: boolean
}

export interface PreferredHostInput {
	hosts: ReadonlyArray<
		Pick<OnlineHost, 'host_id' | 'status' | 'last_seen'> & Partial<Pick<OnlineHost, 'capabilities'>>
	>
	userSelectedHostId: string | null
	lastUsedHostId: string | null
	localHostId: string | null
	localDaemonStarting: boolean
	localDaemonEnabled?: boolean
	nowMs: number
}

export function pickPreferredHostId({
	hosts,
	userSelectedHostId,
	lastUsedHostId,
	localHostId,
	localDaemonStarting,
	localDaemonEnabled = true,
	nowMs,
}: PreferredHostInput): string {
	const launchableHosts = hosts.filter((host) => !isAttachedSessionsOnly({ capabilities: host.capabilities ?? null }))
	const onlineHosts = launchableHosts.filter((host) => getHostStatus(host, nowMs) === 'online')
	const isKnown = (hostId: string | null): hostId is string =>
		hostId !== null && launchableHosts.some((host) => host.host_id === hostId)
	// With the local daemon turned off, an offline local host is a poor default while another host is online.
	// An explicit selection still wins, so an open draft is never retargeted.
	const passOverLocalHost =
		!localDaemonEnabled &&
		localHostId !== null &&
		!onlineHosts.some((host) => host.host_id === localHostId) &&
		onlineHosts.length > 0
	if (isKnown(userSelectedHostId)) return userSelectedHostId
	if (isKnown(lastUsedHostId) && !(passOverLocalHost && lastUsedHostId === localHostId)) return lastUsedHostId
	const localHostHasNoRow = !hosts.some((host) => host.host_id === localHostId)
	if (localHostId && !passOverLocalHost && (isKnown(localHostId) || (localDaemonStarting && localHostHasNoRow))) {
		return localHostId
	}
	return onlineHosts[0]?.host_id ?? ''
}

function pickOnlineHostId(
	onlineHosts: readonly EffectiveHost[],
	userSelectedHostId: string | null,
	lastUsedHostId: string | null,
): string {
	const isOnline = (hostId: string | null): hostId is string =>
		hostId !== null && onlineHosts.some((host) => host.host_id === hostId)
	if (isOnline(userSelectedHostId)) return userSelectedHostId
	if (isOnline(lastUsedHostId)) return lastUsedHostId
	return onlineHosts[0]?.host_id ?? ''
}

export function useEffectiveHost(): UseEffectiveHostResult {
	const { user } = useAuth()
	const [lastUsedHostId] = useLocalStorage<string | null>('openlayer:lastUsedHostId', null)
	const userSelectedHostId = useNewTaskFormStore((s) => s.userSelectedHostId)
	const localDaemonStarting = useLocalDaemonLaunchStore((state) => isLocalDaemonStarting(state.phase))
	const localDaemonEnabled = useSettingsStore((state) => state.localDaemonEnabled)
	const { localHostId, isResolved: localHostIdResolved } = useLocalHostIdState()
	const nowMs = useHostStatsClock()

	const { onlineHostsCollection } = useSync()
	const hostsQuery = useLiveQuery(
		(q) => {
			if (!user?.id) return undefined
			return q
				.from({ hosts: onlineHostsCollection })
				.where(({ hosts }) => eq(hosts.user_id, user.id))
				.select(({ hosts }) => ({
					host_id: hosts.host_id,
					user_id: hosts.user_id,
					host_name: hosts.host_name,
					capabilities: hosts.capabilities,
					status: hosts.status,
					last_seen: hosts.last_seen,
				}))
				.orderBy(({ hosts }) => hosts.host_name, 'asc')
		},
		[onlineHostsCollection, user?.id],
	)

	const knownHosts = useMemo(() => hostsQuery.data?.filter((h) => h.host_id) ?? [], [hostsQuery.data])
	const availableHosts = useMemo<EffectiveHost[]>(
		() =>
			knownHosts.flatMap(({ host_id, user_id, host_name, status, capabilities }) =>
				status === 'online' && !isAttachedSessionsOnly({ capabilities })
					? [{ host_id, user_id, host_name }]
					: [],
			),
		[knownHosts],
	)
	const hasHosts = availableHosts.length > 0

	const hostId = pickOnlineHostId(availableHosts, userSelectedHostId, lastUsedHostId)
	const preferredHostId = pickPreferredHostId({
		hosts: knownHosts,
		userSelectedHostId,
		lastUsedHostId,
		localHostId,
		localDaemonStarting,
		localDaemonEnabled,
		nowMs,
	})

	const isColocated = Boolean(localHostId && hostId && localHostId === hostId)
	const isRemoteHost = hostId ? !isColocated : false

	return {
		isReady: hostsQuery.isReady && localHostIdResolved,
		availableHosts,
		hasHosts,
		hostId,
		preferredHostId,
		isColocated,
		localHostId,
		isRemoteHost,
	}
}
