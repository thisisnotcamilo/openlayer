import { beforeEach, describe, expect, test } from 'vitest'

import { removeFullscreenPresentations, useTaskDiffReviewStore } from '@/hooks/stores/taskDiffReviewStore'

beforeEach(() => {
	useTaskDiffReviewStore.setState({
		selectedFileByTask: {},
		presentationByTask: {},
		preferredPlacement: 'sidebar',
	})
})

describe('removeFullscreenPresentations', () => {
	test('restores the fullscreen origin before presentation state is persisted', () => {
		expect(
			removeFullscreenPresentations({
				'task-sidebar': { active: 'fullscreen', fullscreenOrigin: 'sidebar' },
				'task-primary': { active: 'fullscreen', fullscreenOrigin: 'primary' },
				'task-direct': { active: 'fullscreen', fullscreenOrigin: null },
				'task-open': { active: 'sidebar', fullscreenOrigin: null },
			}),
		).toEqual({
			'task-sidebar': { active: 'sidebar', fullscreenOrigin: null },
			'task-primary': { active: 'primary', fullscreenOrigin: null },
			'task-direct': { active: null, fullscreenOrigin: null },
			'task-open': { active: 'sidebar', fullscreenOrigin: null },
		})
	})
})
