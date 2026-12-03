import { useQuery } from '@tanstack/react-query'

import { useOpenlayerApi } from '@/orpc/client'

export const TITLE_GENERATION_DEBOUNCE_MS = 3_000

export function useTitleAutoGenerate({
	watchedMode,
	debouncedDescription,
	nameManuallyEdited,
}: {
	watchedMode: string
	debouncedDescription: string | undefined
	nameManuallyEdited: boolean
}) {
	const { queryClient: api } = useOpenlayerApi()
	const trimmedDescription = debouncedDescription?.trim() ?? ''

	const titleQuery = useQuery({
		...api.ai.generateTitle.queryOptions({
			input: { text: trimmedDescription },
			context: { silent: true },
		}),
		enabled: watchedMode === 'structured' && trimmedDescription.length >= 10 && !nameManuallyEdited,
	})

	return {
		isGeneratingTitle: titleQuery.isFetching,
		generatedTitle: titleQuery.data?.title ?? null,
	}
}
