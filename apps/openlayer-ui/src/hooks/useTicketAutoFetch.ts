import { useQuery } from '@tanstack/react-query'

import { parseLinearIssueInput } from '@/lib/linear-issue-input'
import { getTicketLookupError } from '@/lib/ticket-lookup-error'
import { useOpenlayerApi } from '@/orpc/client'

export function useTicketAutoFetch({
	watchedMode,
	debouncedTicketId,
}: {
	watchedMode: string
	debouncedTicketId: string
}) {
	const { queryClient: api } = useOpenlayerApi()

	const parsedLinearInput = parseLinearIssueInput(debouncedTicketId ?? '')
	const normalizedLinearId = parsedLinearInput.ok ? parsedLinearInput.issueId : ''

	const linearMetadata = useQuery({
		...api.integrations.linear.getIssueMetadata.queryOptions({
			input: { issueId: normalizedLinearId },
			context: { silent: true },
		}),
		enabled: watchedMode === 'linear' && parsedLinearInput.ok,
	})

	const linearSlug = linearMetadata.data
		? (() => {
				const rawBranch = linearMetadata.data.branch
				if (rawBranch) {
					return rawBranch.includes('/') ? rawBranch.split('/').slice(1).join('/') : rawBranch
				}
				return linearMetadata.data.identifier.toLowerCase()
			})()
		: null

	const linearName = linearMetadata.data ? `[${linearMetadata.data.identifier}] ${linearMetadata.data.title}` : null

	const linearLookupError = watchedMode === 'linear' ? getTicketLookupError(linearMetadata.error) : null

	return {
		isFetchingTicket: linearMetadata.isFetching,

		linearName,
		linearSlug,
		linearTicketUrl: linearMetadata.data?.url ?? null,
		linearLookupError,
	}
}
