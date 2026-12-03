import { useNavigate } from '@tanstack/react-router'
import type { MouseEvent } from 'react'

export const INSTANCE_SETTINGS_PATH = '/settings/instance'

export function useOpenInstanceSettings(): (event?: MouseEvent) => void {
	const navigate = useNavigate()
	return (event) => {
		event?.preventDefault()
		void navigate({ to: INSTANCE_SETTINGS_PATH })
	}
}
