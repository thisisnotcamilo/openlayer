import type { KanbanColumnModel } from '@openlayer/ui/components/kanban'
import { create } from 'zustand'

type KanbanFocusSource = 'keyboard' | 'mouse'

export interface KanbanFocusState {
	focusedTaskId: string | null
	focusSource: KanbanFocusSource | null

	setFocusedTaskId: (taskId: string | null, source: KanbanFocusSource) => void
	enableMouseFocus: () => void
	clearFocus: () => void
	focusAfterTaskRemoved: (columns: KanbanColumnModel[], taskId: string) => void

	focusDown: (columns: KanbanColumnModel[]) => void
	focusUp: (columns: KanbanColumnModel[]) => void
	focusLeft: (columns: KanbanColumnModel[]) => void
	focusRight: (columns: KanbanColumnModel[]) => void
}

interface CardLocation {
	columnIndex: number
	rowIndex: number
}

function locate(columns: KanbanColumnModel[], taskId: string | null): CardLocation | null {
	if (!taskId) return null
	for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
		const column = columns[columnIndex]
		if (column === undefined) continue
		const rowIndex = column.cards.findIndex((card) => card.id === taskId)
		if (rowIndex !== -1) return { columnIndex, rowIndex }
	}
	return null
}

function firstCardId(columns: KanbanColumnModel[]): string | null {
	for (const column of columns) {
		const first = column.cards[0]
		if (first !== undefined) return first.id
	}
	return null
}

function horizontalTarget(columns: KanbanColumnModel[], from: CardLocation, direction: -1 | 1): string | null {
	for (
		let columnIndex = from.columnIndex + direction;
		columnIndex >= 0 && columnIndex < columns.length;
		columnIndex += direction
	) {
		const column = columns[columnIndex]
		if (column === undefined) continue
		const cards = column.cards
		if (cards.length === 0) continue
		const targetRow = Math.min(from.rowIndex, cards.length - 1)
		const card = cards[targetRow]
		if (card === undefined) continue
		return card.id
	}
	return null
}

export const useKanbanFocusStore = create<KanbanFocusState>((set, get) => ({
	focusedTaskId: null,
	focusSource: null,

	setFocusedTaskId: (taskId, source) => set({ focusedTaskId: taskId, focusSource: source }),
	enableMouseFocus: () => set({ focusSource: 'mouse' }),
	clearFocus: () => set({ focusedTaskId: null, focusSource: null }),
	focusAfterTaskRemoved: (columns, taskId) => {
		if (get().focusedTaskId !== taskId) return

		const current = locate(columns, taskId)
		if (!current) {
			set({ focusedTaskId: null, focusSource: null })
			return
		}

		const column = columns[current.columnIndex]
		if (column === undefined) return
		const cards = column.cards
		const target = cards[current.rowIndex + 1]?.id ?? cards[current.rowIndex - 1]?.id ?? null
		set({ focusedTaskId: target, focusSource: target ? 'keyboard' : null })
	},

	focusDown: (columns) => {
		const current = locate(columns, get().focusedTaskId)
		if (!current) {
			const first = firstCardId(columns)
			if (first) set({ focusedTaskId: first, focusSource: 'keyboard' })
			return
		}
		const column = columns[current.columnIndex]
		if (column === undefined) return
		const cards = column.cards
		const nextRow = Math.min(current.rowIndex + 1, cards.length - 1)
		const card = cards[nextRow]
		if (card === undefined) return
		set({ focusedTaskId: card.id, focusSource: 'keyboard' })
	},

	focusUp: (columns) => {
		const current = locate(columns, get().focusedTaskId)
		if (!current) {
			const first = firstCardId(columns)
			if (first) set({ focusedTaskId: first, focusSource: 'keyboard' })
			return
		}
		const column = columns[current.columnIndex]
		if (column === undefined) return
		const cards = column.cards
		const prevRow = Math.max(current.rowIndex - 1, 0)
		const card = cards[prevRow]
		if (card === undefined) return
		set({ focusedTaskId: card.id, focusSource: 'keyboard' })
	},

	focusLeft: (columns) => {
		const current = locate(columns, get().focusedTaskId)
		if (!current) {
			const first = firstCardId(columns)
			if (first) set({ focusedTaskId: first, focusSource: 'keyboard' })
			return
		}
		const target = horizontalTarget(columns, current, -1)
		if (target) set({ focusedTaskId: target, focusSource: 'keyboard' })
	},

	focusRight: (columns) => {
		const current = locate(columns, get().focusedTaskId)
		if (!current) {
			const first = firstCardId(columns)
			if (first) set({ focusedTaskId: first, focusSource: 'keyboard' })
			return
		}
		const target = horizontalTarget(columns, current, 1)
		if (target) set({ focusedTaskId: target, focusSource: 'keyboard' })
	},
}))
