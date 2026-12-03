import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { useFocusStore } from '@/hooks/stores/focusStore'

import { useFocusCursorScroll } from './useFocusCursorScroll'

const container = document.createElement('div')
const rowA = document.createElement('div')
const rowB = document.createElement('div')
rowA.dataset.taskId = 'a'
rowB.dataset.taskId = 'b'
container.append(rowA, rowB)

beforeEach(() => {
	rowA.scrollIntoView = vi.fn()
	rowB.scrollIntoView = vi.fn()
	useFocusStore.setState({ focusedTaskDraftId: null, focusSource: null })
	renderHook(() =>
		useFocusCursorScroll(
			{ current: container },
			(state) => (state.focusedTaskDraftId ? `[data-task-id="${state.focusedTaskDraftId}"]` : null),
			'instant',
		),
	)
})

afterEach(cleanup)

test('Given a list, when the cursor moves to a row, then that row scrolls into view', () => {
	useFocusStore.getState().setFocusedTaskDraftId('b', 'keyboard')

	expect(rowB.scrollIntoView).toHaveBeenCalledWith({ behavior: 'instant', block: 'nearest' })
	expect(rowA.scrollIntoView).not.toHaveBeenCalled()
})

test('Given a focused row, when unrelated focus state changes, then the row does not scroll again', () => {
	useFocusStore.getState().setFocusedTaskDraftId('a', 'keyboard')
	useFocusStore.getState().setFocusedSessionId('other', 'keyboard')

	expect(rowA.scrollIntoView).toHaveBeenCalledTimes(1)
})

test('Given a mounted list, when it unmounts, then cursor moves no longer scroll', () => {
	cleanup()
	useFocusStore.getState().setFocusedTaskDraftId('a', 'keyboard')

	expect(rowA.scrollIntoView).not.toHaveBeenCalled()
})
