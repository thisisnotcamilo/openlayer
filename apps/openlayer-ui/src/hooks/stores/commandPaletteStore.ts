import type React from 'react'
import { create } from 'zustand'

import type { ShortcutDisplay } from '@/hotkeysCatalog'

export interface CommandPaletteAction {
	id: string
	label: string
	icon?: React.ComponentType<{ className?: string }>
	shortcut?: string | ShortcutDisplay
	enabled?: boolean
	onSelect: () => void
}

interface CommandPaletteState {
	isOpen: boolean
	open: () => void
	close: () => void
	toggle: () => void

	searchValue: string
	setSearchValue: (value: string) => void

	searchIncludeShared: boolean
	setSearchIncludeShared: (value: boolean) => void

	selectedSessionIds: Set<string>

	activeSessionsTab: 'live' | null

	setActiveSessionsTab: (tab: 'live' | null) => void

	resetSessionContext: () => void

	actions: Map<string, CommandPaletteAction>
	registerAction: (action: CommandPaletteAction) => void
	unregisterAction: (id: string) => void
}

export const useCommandPaletteStore = create<CommandPaletteState>((set) => ({
	isOpen: false,
	open: () => {
		set({ isOpen: true })
	},
	close: () => set({ isOpen: false, searchValue: '' }),
	toggle: () => set((state) => (state.isOpen ? { isOpen: false, searchValue: '' } : { isOpen: true })),

	searchValue: '',
	setSearchValue: (value) => set({ searchValue: value }),

	searchIncludeShared: true,
	setSearchIncludeShared: (value) => set({ searchIncludeShared: value }),

	selectedSessionIds: new Set(),
	activeSessionsTab: null,

	setActiveSessionsTab: (tab) => set({ activeSessionsTab: tab }),

	resetSessionContext: () =>
		set({
			activeSessionsTab: null,
		}),

	actions: new Map<string, CommandPaletteAction>(),
	registerAction: (action) =>
		set((state) => {
			const next = new Map(state.actions)
			next.set(action.id, action)
			return { actions: next }
		}),
	unregisterAction: (id) =>
		set((state) => {
			const next = new Map(state.actions)
			next.delete(id)
			return { actions: next }
		}),
}))
