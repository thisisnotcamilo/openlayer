import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'

import { useCommandPaletteStore } from '@/hooks/stores/commandPaletteStore'

import { useCommandPaletteAction } from './useCommandPaletteAction'

afterEach(cleanup)

function selectRegisteredAction(id: string) {
	useCommandPaletteStore.getState().actions.get(id)?.onSelect()
}

test('Given a registered action, when the caller re-renders with a new handler, then selecting it runs the latest handler', () => {
	const calls: string[] = []
	const { rerender } = renderHook(
		({ label }) => useCommandPaletteAction({ id: 'demo', label: 'Demo', onSelect: () => calls.push(label) }),
		{
			initialProps: { label: 'first' },
		},
	)

	rerender({ label: 'second' })
	selectRegisteredAction('demo')

	expect(calls).toEqual(['second'])
})

test('Given a registered action, when the caller re-renders with a new handler, then the registry entry is not replaced', () => {
	const { rerender } = renderHook(
		({ label }) => useCommandPaletteAction({ id: 'stable', label: 'Stable', onSelect: () => label }),
		{
			initialProps: { label: 'first' },
		},
	)
	const registered = useCommandPaletteStore.getState().actions.get('stable')

	rerender({ label: 'second' })

	expect(useCommandPaletteStore.getState().actions.get('stable')).toBe(registered)
})

test('Given a registered action, when the caller unmounts, then the action leaves the palette', () => {
	const { unmount } = renderHook(() => useCommandPaletteAction({ id: 'gone', label: 'Gone', onSelect: () => {} }))

	unmount()

	expect(useCommandPaletteStore.getState().actions.has('gone')).toBe(false)
})
