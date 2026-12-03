import { afterEach, describe, expect, it } from 'vitest'

import { isTauri } from './utils'

afterEach(() => {
	delete (window as Window & { __TAURI__?: unknown }).__TAURI__
})

describe('desktop runtime detection', () => {
	it('recognizes Tauri as desktop', () => {
		;(window as Window & { __TAURI__?: unknown }).__TAURI__ = {}

		expect(isTauri()).toBe(true)
	})

	it('keeps browser clients out of desktop-only features', () => {
		expect(isTauri()).toBe(false)
	})
})
