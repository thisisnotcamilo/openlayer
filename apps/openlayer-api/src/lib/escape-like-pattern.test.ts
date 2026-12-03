import { describe, expect, test } from 'vitest'

import { escapeLikePattern } from './escape-like-pattern'

describe('escapeLikePattern', () => {
	test('Given a title with LIKE wildcards and a backslash, then each is escaped once', () => {
		expect(escapeLikePattern('50%_off\\now')).toBe('50\\%\\_off\\\\now')
	})

	test('Given plain text, then it is unchanged', () => {
		expect(escapeLikePattern('Refactor auth (fork 2)')).toBe('Refactor auth (fork 2)')
	})
})
