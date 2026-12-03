import { useAuth } from '@openlayer/auth-client/react'
import { useNavigate } from '@tanstack/react-router'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useMountEffect } from '@/hooks/useMountEffect'
import { useUserInfo } from '@/hooks/useUserInfo'

export type SettingsSection =
	| 'general'
	| 'keybindings'
	| 'agent-sign-in'
	| 'agent'
	| 'tips'
	| 'experiments'
	| 'projects'
	| 'personal-access-tokens'
	| 'instance'
	| 'users'
	| 'metrics'
	| 'advanced-metrics'
	| 'daemons'
	| 'sync'
	| 'diagnostics'

export const DEFAULT_SETTINGS_SECTION: SettingsSection = 'general'

export const SETTINGS_SECTION_PATHS = {
	general: '/settings/general',
	keybindings: '/settings/keybindings',
	'agent-sign-in': '/settings/agent-sign-in',
	agent: '/settings/agent',
	tips: '/settings/tips',
	experiments: '/settings/experiments',
	projects: '/settings/projects',
	'personal-access-tokens': '/settings/personal-access-tokens',
	instance: '/settings/instance',
	users: '/settings/users',
	metrics: '/settings/metrics',
	'advanced-metrics': '/settings/advanced-metrics',
	daemons: '/settings/daemons',
	sync: '/settings/sync',
	diagnostics: '/settings/diagnostics',
} as const satisfies Record<SettingsSection, `/settings/${SettingsSection}`>

export const SETTINGS_SECTION_LABELS = {
	general: 'General',
	keybindings: 'Keybindings',
	'agent-sign-in': 'Sign-in',
	agent: 'Defaults',
	tips: 'Tips',
	experiments: 'Experiments',
	projects: 'Projects',
	'personal-access-tokens': 'Personal access tokens',
	instance: 'Instance',
	users: 'Users',
	metrics: 'Team metrics',
	'advanced-metrics': 'Advanced metrics',
	daemons: 'Hosts',
	sync: 'Sync',
	diagnostics: 'Diagnostics',
} as const satisfies Record<SettingsSection, string>

const SETTINGS_SECTION_TITLES: Partial<Record<SettingsSection, string>> = {
	'agent-sign-in': 'Coding agent sign-in',
	agent: 'Coding agent defaults',
}

export function getSettingsSectionTitle(section: SettingsSection): string {
	return SETTINGS_SECTION_TITLES[section] ?? SETTINGS_SECTION_LABELS[section]
}

export function isSettingsSection(value: string | undefined): value is SettingsSection {
	return value !== undefined && value in SETTINGS_SECTION_LABELS
}

export interface SettingsVisibilityContext {
	administers: boolean
	projectsV2Enabled?: boolean
	advancedMetricsVisible?: boolean
}

export function isSettingsSectionVisible(section: SettingsSection, context: SettingsVisibilityContext): boolean {
	switch (section) {
		case 'projects':
			return context.projectsV2Enabled === true
		case 'instance':
		case 'users':
			return context.administers
		case 'advanced-metrics':
			return context.advancedMetricsVisible === true
		default:
			return true
	}
}

export function useSettingsVisibilityContext(): SettingsVisibilityContext {
	const { administers } = useAuth()
	const projectsV2Enabled = useSettingsStore((s) => s.projectsV2Enabled)
	const { advancedMetricsVisible } = useUserInfo()
	return { administers, projectsV2Enabled, advancedMetricsVisible }
}

export interface SettingsSectionGroup {
	label?: string
	sections: SettingsSection[]
}

export const SETTINGS_SECTION_GROUPS: SettingsSectionGroup[] = [
	{ sections: ['general', 'projects', 'keybindings', 'tips', 'experiments'] },
	{ label: 'Coding agents', sections: ['agent-sign-in', 'agent'] },
	{ label: 'Account', sections: ['personal-access-tokens'] },
	{ label: 'Administration', sections: ['instance', 'users', 'metrics', 'advanced-metrics'] },
	{ label: 'System', sections: ['daemons', 'sync', 'diagnostics'] },
]

export function useRedirectHiddenSettingsSectionOnMount(section: SettingsSection): void {
	const navigate = useNavigate()
	const context = useSettingsVisibilityContext()
	const visible = isSettingsSectionVisible(section, context)

	useMountEffect(() => {
		if (!visible) {
			navigate({ to: SETTINGS_SECTION_PATHS[DEFAULT_SETTINGS_SECTION], replace: true })
		}
	})
}
