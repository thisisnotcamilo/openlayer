import { getMemberDisplayName, getMemberInitials } from '@openlayer/ui/administration/member'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'

import { useOpenlayerApi } from '@/orpc/client'

export interface OrgMember {
	id: string
	email: string
	firstName?: string
	lastName?: string
	profilePictureUrl?: string
}

export interface ResolvedMember extends OrgMember {
	displayName: string
	initials: string
	avatarUrl?: string
}

function resolveMember(member: OrgMember): ResolvedMember {
	return {
		...member,
		displayName: getMemberDisplayName(member, member.email),
		initials: getMemberInitials(member),
		avatarUrl: member.profilePictureUrl,
	}
}

export function useOrgMembers() {
	const { queryClient } = useOpenlayerApi()

	const { data, isLoading } = useQuery(
		queryClient.organization.members.list.queryOptions({
			input: {},
			staleTime: 0,
			refetchOnMount: 'always',
			refetchInterval: 900_000,
		}),
	)

	const membersMap = useMemo(() => {
		const map = new Map<string, OrgMember>()
		if (data?.members) {
			for (const member of data.members) {
				map.set(member.id, member)
			}
		}
		return map
	}, [data])

	const members = useMemo<ResolvedMember[]>(() => Array.from(membersMap.values(), resolveMember), [membersMap])

	const memberFor = useCallback(
		(id: string): ResolvedMember | undefined => {
			const member = membersMap.get(id)
			return member ? resolveMember(member) : undefined
		},
		[membersMap],
	)

	return { membersMap, members, memberFor, isLoading }
}

export function useActiveOrgMembers() {
	const { queryClient } = useOpenlayerApi()

	const { data, isLoading } = useQuery(
		queryClient.organization.members.listActive.queryOptions({
			input: {},
			staleTime: 900_000,
			refetchInterval: 900_000,
		}),
	)

	return { members: data?.members ?? [], isLoading }
}
