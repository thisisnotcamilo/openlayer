import { afterEach, describe, expect, test } from 'vitest'

import { useTaskSettingsStore } from '@/hooks/stores/taskSettingsStore'

const STORAGE_KEY = 'openlayer-task-settings'

describe('taskSettingsStore', () => {
	afterEach(() => {
		localStorage.removeItem(STORAGE_KEY)
		useTaskSettingsStore.setState({ v2IssueSource: 'inline' })
	})

	test('rehydrates a remembered Jira issue source as inline', async () => {
		// Given a version 1 snapshot saved while Jira was still an issue source
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({ state: { v2IssueSource: 'jira', v2Workflow: 'oneshot' }, version: 1 }),
		)

		// When the store rehydrates, then the source falls back to inline and other settings survive
		await useTaskSettingsStore.persist.rehydrate()

		expect(useTaskSettingsStore.getState().v2IssueSource).toBe('inline')
		expect(useTaskSettingsStore.getState().v2Workflow).toBe('oneshot')
	})
})
