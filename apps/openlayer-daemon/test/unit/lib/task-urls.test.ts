import { afterEach, describe, expect, test, vi } from 'vitest'

import { getTaskDeepLinkUrl } from '../../../src/lib/task-urls'

afterEach(() => {
	vi.unstubAllEnvs()
	vi.resetModules()
})

describe('getTaskDeepLinkUrl', () => {
	test('uses the app origin and enables native handoff', () => {
		expect(getTaskDeepLinkUrl('task-123')).toBe('https://app.vitest.test/tasks/task-123?deep=true')
	})

	test('has no link when no app origin is configured', async () => {
		vi.stubEnv('OPENLAYER_APP_ORIGIN', '')
		vi.resetModules()
		const artifactUrls = await import('../../../src/lib/task-urls')

		expect(artifactUrls.getTaskDeepLinkUrl('task-123')).toBeUndefined()
	})
})
