import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import type { TaskViewMode } from '@/lib/tasks/taskScope'

type TaskViewLayout = 'list' | 'board'

interface TaskViewPreferencesState {
	layout: TaskViewLayout
	mode: TaskViewMode
	selectedUserIds: string[]
	grouped: boolean

	setLayout: (layout: TaskViewLayout) => void
	setMode: (mode: TaskViewMode) => void
	setSelectedUserIds: (userIds: string[]) => void
	setGrouped: (grouped: boolean) => void
}

// The storage key is unchanged from the Kanban-only store this replaces, so existing filter
// values rehydrate.
export const useTaskViewPreferencesStore = create<TaskViewPreferencesState>()(
	persist(
		(set) => ({
			layout: 'board',
			mode: 'everything',
			selectedUserIds: [],
			grouped: false,

			setLayout: (layout) => set({ layout }),
			setMode: (mode) => set({ mode }),
			setSelectedUserIds: (selectedUserIds) => set({ selectedUserIds }),
			setGrouped: (grouped) => set({ grouped }),
		}),
		{
			name: 'openlayer-kanban-preferences',
			partialize: (state) => ({
				layout: state.layout,
				mode: state.mode,
				selectedUserIds: state.selectedUserIds,
				grouped: state.grouped,
			}),
		},
	),
)
