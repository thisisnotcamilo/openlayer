import { useMutation } from '@tanstack/react-query'
import { useCallback } from 'react'
import { toast } from 'sonner'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useOpenlayerApi } from '@/orpc/client'

export function useDismissOnboardingAction() {
	const { queryClient: api } = useOpenlayerApi()
	const { mutate } = useMutation(
		api.auth.user.settings.update.mutationOptions({
			onMutate: (input) => {
				const settings = useSettingsStore.getState()
				const previous = settings.onboardingDismissedAt
				settings.setOnboardingDismissedAt(input.onboardingDismissedAt ?? null)
				settings.markMutationInFlight()
				return { previous }
			},
			onSuccess: (data) => useSettingsStore.getState().settleMutation(data),
			onError: (_error, _input, context) => {
				useSettingsStore.setState({ onboardingDismissedAt: context?.previous ?? null })
				useSettingsStore.getState().settleMutation()
				toast.error('Could not save onboarding preference. Try again.')
			},
		}),
	)

	return useCallback(
		(dismissed = true) => {
			const dismissedAt = dismissed ? Date.now() : null
			mutate({ onboardingDismissedAt: dismissedAt })
		},
		[mutate],
	)
}
