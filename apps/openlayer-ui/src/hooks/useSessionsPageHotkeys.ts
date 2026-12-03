import { useHotkeys } from '@humanlayer/react-hotkeys-hook'

import type { SessionsTab } from '@/components/sessions-page/SessionsPage'

import type { HotkeyScope } from './hotkeys/scopes'

export interface UseSessionsPageHotkeysOptions {
	scope: HotkeyScope
	enabled?: boolean
	isEditing?: boolean
	isCommandPaletteOpen?: boolean
	activeTab: SessionsTab

	onTabChange: (tab: SessionsTab) => void

	onCreateSession: () => void
	onCreateTask?: () => void
}

export function useSessionsPageHotkeys({
	scope,
	enabled = true,
	isEditing = false,
	isCommandPaletteOpen = false,
	activeTab,
	onTabChange,
	onCreateSession,
	onCreateTask,
}: UseSessionsPageHotkeysOptions) {
	const isHotkeysEnabled = enabled && !isEditing && !isCommandPaletteOpen

	const tabs: SessionsTab[] = ['tasks', 'sessions', 'drafts']

	useHotkeys(
		'1',
		() => onTabChange('tasks'),
		{
			scopes: [scope],
			enabled: isHotkeysEnabled,
			preventDefault: true,
		},
		[onTabChange, isHotkeysEnabled],
	)

	useHotkeys(
		'2',
		() => onTabChange('sessions'),
		{
			scopes: [scope],
			enabled: isHotkeysEnabled,
			preventDefault: true,
		},
		[onTabChange, isHotkeysEnabled],
	)

	useHotkeys(
		'3',
		() => onTabChange('drafts'),
		{
			scopes: [scope],
			enabled: isHotkeysEnabled,
			preventDefault: true,
		},
		[onTabChange, isHotkeysEnabled],
	)

	useHotkeys(
		'tab',
		(e) => {
			e.preventDefault()
			const currentIndex = tabs.indexOf(activeTab)
			const nextIndex = (currentIndex + 1) % tabs.length
			const nextTab = tabs[nextIndex]
			if (nextTab === undefined) return
			onTabChange(nextTab)
		},
		{
			scopes: [scope],
			enabled: isHotkeysEnabled,
			preventDefault: true,
		},
		[activeTab, onTabChange, isHotkeysEnabled],
	)

	useHotkeys(
		'shift+tab',
		(e) => {
			e.preventDefault()
			const currentIndex = tabs.indexOf(activeTab)
			const prevIndex = (currentIndex - 1 + tabs.length) % tabs.length
			const prevTab = tabs[prevIndex]
			if (prevTab === undefined) return
			onTabChange(prevTab)
		},
		{
			scopes: [scope],
			enabled: isHotkeysEnabled,
			preventDefault: true,
		},
		[activeTab, onTabChange, isHotkeysEnabled],
	)

	useHotkeys(
		'c',
		() => onCreateSession(),
		{
			scopes: [scope],
			enabled: isHotkeysEnabled,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[onCreateSession, isHotkeysEnabled],
	)

	useHotkeys(
		't',
		(e) => {
			e.stopPropagation()
			onCreateTask?.()
		},
		{
			scopes: [scope],
			enabled: isHotkeysEnabled,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[onCreateTask, isHotkeysEnabled],
	)
}
