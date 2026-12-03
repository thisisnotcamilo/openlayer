import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { getArtifactSharingUrl, getInstanceSettingsUrl } from './artifact-links'

describe('getArtifactSharingUrl', () => {
	beforeEach(() => {
		vi.stubEnv('VITE_PUBLIC_APP_ORIGIN', 'https://app.example.com')
	})

	afterEach(() => {
		vi.unstubAllEnvs()
	})

	test('targets the authenticated task and opens the artifact when public access is off', () => {
		expect(getArtifactSharingUrl('task-id', 'artifact-id', 'off', 'existing-key')).toBe(
			'https://app.example.com/tasks/task-id?artifactId=artifact-id',
		)
	})

	test('targets the app capability viewer when public viewing is on', () => {
		expect(getArtifactSharingUrl('task-id', 'artifact-id', 'view', 'share-key')).toBe(
			'https://app.example.com/shared/artifacts/artifact-id?key=share-key',
		)
	})

	test('waits for the server-owned key on first enablement', () => {
		expect(getArtifactSharingUrl('task-id', 'artifact-id', 'view', null)).toBeNull()
	})
})

describe('instance settings link', () => {
	afterEach(() => {
		vi.unstubAllEnvs()
	})

	test('points at the settings section on the app origin', () => {
		vi.stubEnv('VITE_PUBLIC_APP_ORIGIN', 'https://app.example.com')
		expect(getInstanceSettingsUrl()).toBe('https://app.example.com/settings/instance')
	})
})
