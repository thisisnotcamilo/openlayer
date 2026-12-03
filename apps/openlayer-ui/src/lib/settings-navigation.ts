import type { RouterHistory, useNavigate } from '@tanstack/react-router'

import {
	DEFAULT_SETTINGS_SECTION,
	SETTINGS_SECTION_PATHS,
	type SettingsSection,
} from '@/components/settings/settings-sections'

export type NavigateFn = ReturnType<typeof useNavigate>

export function navigateToSettings(navigate: NavigateFn, section?: SettingsSection): void {
	navigate({ to: SETTINGS_SECTION_PATHS[section ?? DEFAULT_SETTINGS_SECTION] })
}

export function navigateWithinSettings(navigate: NavigateFn, section: SettingsSection): void {
	navigate({ to: SETTINGS_SECTION_PATHS[section], replace: true })
}

export function navigateBackFromSettings(history: Pick<RouterHistory, 'back' | 'canGoBack' | 'replace'>): void {
	if (history.canGoBack()) {
		history.back()
		return
	}

	history.replace('/')
}
