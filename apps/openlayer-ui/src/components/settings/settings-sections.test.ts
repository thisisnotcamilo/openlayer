import { describe, expect, test } from 'vitest'

import {
	isSettingsSectionVisible,
	SETTINGS_SECTION_GROUPS,
	SETTINGS_SECTION_LABELS,
	SETTINGS_SECTION_PATHS,
} from './settings-sections'

describe('administration settings registration', () => {
	test('registers instance settings, users, and metrics in Administration', () => {
		expect(SETTINGS_SECTION_PATHS.users).toBe('/settings/users')
		expect(SETTINGS_SECTION_LABELS.users).toBe('Users')
		expect(SETTINGS_SECTION_GROUPS).toContainEqual({
			label: 'Administration',
			sections: ['instance', 'users', 'metrics', 'advanced-metrics'],
		})
	})

	test('is visible only to organization admins', () => {
		const base = { projectsV2Enabled: false }
		expect(isSettingsSectionVisible('users', { ...base, administers: true })).toBe(true)
		expect(isSettingsSectionVisible('users', { ...base, administers: false })).toBe(false)
	})

	test('shows team metrics to every member and advanced metrics only to its audience', () => {
		const member = { administers: false, projectsV2Enabled: false }
		expect(isSettingsSectionVisible('metrics', member)).toBe(true)
		expect(isSettingsSectionVisible('advanced-metrics', { ...member, advancedMetricsVisible: false })).toBe(false)
		expect(isSettingsSectionVisible('advanced-metrics', { ...member, advancedMetricsVisible: true })).toBe(true)
	})
})
