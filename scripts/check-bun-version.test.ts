import { describe, expect, test } from 'vitest'

import { bunVersionMismatch } from './check-bun-version'

describe('bunVersionMismatch', () => {
	test('accepts the running Bun when packageManager declares the same version', () => {
		expect(bunVersionMismatch('bun@1.4.4', '1.4.4')).toBeUndefined()
	})

	test('names both versions when the running Bun differs from packageManager', () => {
		const message = bunVersionMismatch('bun@1.3.14', '1.4.4')
		expect(message).toContain('bun 1.4.4 is running')
		expect(message).toContain('bun@1.3.14')
	})

	test('rejects a packageManager that is missing or names another tool', () => {
		expect(bunVersionMismatch(undefined, '1.4.4')).toContain('must be "bun@<version>"')
		expect(bunVersionMismatch('pnpm@10.0.0', '1.4.4')).toContain('must be "bun@<version>"')
	})
})
