import { describe, expect, it } from 'vitest'

import { buildDisplayLabel } from '@/lib/config'

describe('buildDisplayLabel', () => {
	it('shows the stack name for stack-local native builds', () => {
		expect(buildDisplayLabel({ type: 'local', devstackId: 'feature-native' })).toBe('devstk-feature-native')
	})

	it('marks a local build without a stack identity', () => {
		expect(buildDisplayLabel({ type: 'local', devstackId: null })).toBe('Local')
	})

	it('shows no label on a production build', () => {
		expect(buildDisplayLabel({ type: 'prod', devstackId: null })).toBeNull()
	})
})
