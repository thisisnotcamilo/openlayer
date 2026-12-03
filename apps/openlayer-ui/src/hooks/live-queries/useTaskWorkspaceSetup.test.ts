import { describe, expect, test } from 'vitest'

import { deriveTaskWorkspaceSetupView } from './useTaskWorkspaceSetup'

const hosts = [
	{ host_id: 'own-host', host_name: 'mine', user_id: 'viewer' },
	{ host_id: 'teammate-host', host_name: 'theirs', user_id: 'teammate' },
]

describe('deriveTaskWorkspaceSetupView', () => {
	test.each([
		['own-host', true],
		['teammate-host', false],
	])('given the task runs on %s, the viewer may rerun its setup: %s', (preferredHostId, expected) => {
		const view = deriveTaskWorkspaceSetupView({
			rows: [],
			hosts,
			ownHostIds: new Set(['own-host']),
			preferredHostId,
			isReady: true,
		})

		expect(view.activeHostRunByViewer).toBe(expected)
	})

	test('a task with no host offers no setup actions', () => {
		const view = deriveTaskWorkspaceSetupView({ rows: [], hosts, ownHostIds: new Set(['own-host']), isReady: true })

		expect(view.activeHostRunByViewer).toBe(false)
	})
})
