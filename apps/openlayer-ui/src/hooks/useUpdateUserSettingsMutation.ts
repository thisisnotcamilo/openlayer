import { isDefinedError } from '@orpc/client'
import { useMutation } from '@tanstack/react-query'
import { useCallback } from 'react'
import { toast } from 'sonner'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useOpenlayerApi } from '@/orpc/client'

export function useUpdateUserSettingsMutation() {
	const { queryClient: api } = useOpenlayerApi()
	const { mutate, isPending } = useMutation(
		api.auth.user.settings.update.mutationOptions({
			onSuccess: (data) => useSettingsStore.getState().settleMutation(data),
			onError: (error) => {
				useSettingsStore.getState().settleMutation()
				if (isDefinedError(error) && error.code === 'FEATURE_DISABLED_BY_ORG') {
					toast.error('Feature disabled by organization')
				}
			},
		}),
	)

	const updateUserSettings = useCallback(
		(input: Parameters<typeof mutate>[0]) => {
			useSettingsStore.getState().markMutationInFlight()
			mutate(input)
		},
		[mutate],
	)

	return { updateUserSettings, isPending }
}
