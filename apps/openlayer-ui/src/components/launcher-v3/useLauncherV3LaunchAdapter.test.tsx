import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { createLauncherV3DraftPersistence } from '@/modules/launcher-v3/launcher-v3-drafts'
import {
	LAUNCHER_V3_EVENT_ID as EVENT_ID,
	LAUNCHER_V3_SESSION_ID as SESSION_ID,
	LAUNCHER_V3_TASK_ID as TASK_ID,
	launcherV3Command,
} from '@/modules/launcher-v3/launcher-v3-test-fixtures'

import { createLauncherV3DraftLifecycle } from './drafts/useLauncherV3DraftController'
import { type LauncherV3LaunchAdapterDependencies, useLauncherV3LaunchAdapter } from './useLauncherV3LaunchAdapter'

function adapterDependencies() {
	const ids = [TASK_ID, SESSION_ID, EVENT_ID]
	const navigate = vi.fn<LauncherV3LaunchAdapterDependencies['success']['navigate']>()
	const dependencies: LauncherV3LaunchAdapterDependencies = {
		draftLifecycle: createLauncherV3DraftLifecycle({
			persistence: createLauncherV3DraftPersistence(window.localStorage, { userId: 'user-1' }),
			createId: () => ids.shift() ?? 'unexpected-id',
		}),
		tasks: {
			launchDraft: vi.fn(async () => ({
				outcome: 'created' as const,
				taskId: TASK_ID,
				firstSessionId: SESSION_ID,
				transactionId: 'tx-1',
				task: { id: TASK_ID } as never,
			})),
			createV2: vi.fn(),
			waitForTask: vi.fn(async () => {}),
			waitForSession: vi.fn(async () => {}),
		},
		success: {
			applyOptimisticLaunch: vi.fn(),
			rememberLaunch: vi.fn(),
			navigate,
		},
	}
	return { dependencies, navigate }
}

describe('useLauncherV3LaunchAdapter', () => {
	it('navigates to the new task after the API creates it', async () => {
		// Given the launcher is open and the API accepts the launch
		const { dependencies, navigate } = adapterDependencies()
		const { result } = renderHook(() => useLauncherV3LaunchAdapter(dependencies))

		// When the user submits the composer
		await act(() => result.current.onSubmit(launcherV3Command()))

		// Then the router replaces the composer with the new task's page
		expect(navigate).toHaveBeenCalledWith({ to: '/tasks/$taskId', params: { taskId: TASK_ID }, replace: true })
	})
})
