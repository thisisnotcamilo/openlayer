import type { CodingAgent } from '@openlayer/schemas/coding-agent'
import { type ClaudeUsageLimits, usageLimitsForAgent } from '@openlayer/schemas/zod/host/usage-limits'
import { and, eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'

interface HostRegistrationIdentity {
	hostId: string
	userId: string
}

export function useHostUsageLimits(
	identity: HostRegistrationIdentity | undefined | null,
	codingAgent: CodingAgent | null | undefined,
): ClaudeUsageLimits | null {
	const { onlineHostsCollection } = useSync()
	const hostId = identity?.hostId
	const userId = identity?.userId

	const result = useLiveQuery(
		(q) => {
			if (!hostId || !userId) return undefined
			return q
				.from({ hosts: onlineHostsCollection })
				.select(({ hosts }) => ({ coding_agent_usage_limits: hosts.coding_agent_usage_limits }))
				.where(({ hosts }) => and(eq(hosts.host_id, hostId), eq(hosts.user_id, userId)))
		},
		[onlineHostsCollection, hostId, userId],
	)

	return usageLimitsForAgent(codingAgent, result.data?.[0]?.coding_agent_usage_limits)
}
