import { describe, expect, it } from 'vitest'

import { parseBundledFilePath } from '../../src/plugins/bundled-file'

describe('bundled file parsers', () => {
	it('accepts Bun file import paths', () => {
		expect(parseBundledFilePath('/tmp/plugin.json')).toBe('/tmp/plugin.json')
	})

	it('rejects invalid bundled file paths', () => {
		expect(() => parseBundledFilePath({ path: '/tmp/plugin.json' })).toThrow()
	})
})
