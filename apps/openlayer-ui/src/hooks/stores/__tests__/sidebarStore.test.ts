import { describe, expect, test } from 'vitest'

import { useSidebarStore } from '../sidebarStore'

describe('sidebar store', () => {
	test('defaults to a collapsed sidebar', () => {
		expect(useSidebarStore.getState().sidebarCollapsed).toBe(true)
	})
})
