import { beforeEach, describe, expect, test } from 'vitest'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useSettingsSyncStore } from '@/hooks/stores/settingsSyncStore'

/**
 * Tests for `applyServerSettings`, the reconciler that folds the polled server
 * settings response into the store.
 *
 * Two behaviors matter and are easy to regress:
 * - The mutation guard: within MUTATION_GUARD_MS (5s) of a local mutation, the
 *   server-synced *user* settings must NOT clobber the optimistic local value.
 * - Org / effective settings and integration flags are authoritative and are
 *   *always* applied, regardless of the guard.
 */

type ServerSettingsResponse = Parameters<ReturnType<typeof useSettingsStore.getState>['applyServerSettings']>[0]

function makeResponse(overrides?: {
	userSettings?: Partial<ServerSettingsResponse['userSettings']>
	effective?: Partial<ServerSettingsResponse['effective']>
	orgSettings?: Partial<ServerSettingsResponse['orgSettings']>
	linearNeedsReauth?: boolean
}): ServerSettingsResponse {
	return {
		effective: {
			experimentalSubagentsEnabled: true,
			haikuResearchSubagentsEnabled: true,
			linearEnabled: true,
			...overrides?.effective,
		},
		userSettings: {
			theme: 'dracula',
			experimentalSubagentsEnabled: true,
			haikuResearchSubagentsEnabled: true,
			defaultModel: 'sonnet',
			defaultAgent: 'codelayer',
			preferBatchQueueDelivery: false,
			showTaskPhaseLabels: true,
			projectsV2Enabled: true,
			onboardingDismissedAt: null,
			experiments: { githubPrPanelEnabled: true },
			firstTaskCompletedAt: 1_700_000_000_100,
			firstStructuredWorkflowCompletedAt: 1_700_000_000_200,
			firstInboundCommentReceivedAt: 1_700_000_000_300,
			...overrides?.userSettings,
		},
		orgSettings: {
			experimentalSubagentsEnabled: true,
			haikuResearchSubagentsEnabled: true,
			linearIntegrationEnabled: true,
			enableCreatingPubliclyShareableLinks: false,
			commitTrackingEnabled: true,
			multiplayerPromptingEnabled: true,
			...overrides?.orgSettings,
		},
		...(overrides?.linearNeedsReauth !== undefined ? { linearNeedsReauth: overrides.linearNeedsReauth } : {}),
	}
}

describe('settingsStore applyServerSettings', () => {
	const scope = 'user-1'

	test('syncs the existing dismissal preference, guards optimistic changes, and accepts reopening', () => {
		useSettingsSyncStore.setState({ lastMutationAt: 0 })
		useSettingsStore
			.getState()
			.applyServerSettings(makeResponse({ userSettings: { onboardingDismissedAt: 123 } }), scope)
		expect(useSettingsStore.getState().onboardingDismissedAt).toBe(123)
		useSettingsStore.getState().markMutationInFlight()
		useSettingsStore.getState().applyServerSettings(makeResponse(), scope)
		expect(useSettingsStore.getState().onboardingDismissedAt).toBe(123)
		useSettingsSyncStore.setState({ lastMutationAt: 0 })
		useSettingsStore.getState().applyServerSettings(makeResponse(), scope)
		expect(useSettingsStore.getState().onboardingDismissedAt).toBeNull()
	})
	beforeEach(() => {
		// Reset the fields these tests read/write to a known baseline. The store is
		// a persisted singleton, so we set state explicitly rather than relying on
		// the (possibly migrated) initial values.
		useSettingsSyncStore.setState({ lastMutationAt: 0, requestedScope: scope, appliedScope: null })
		useSettingsStore.setState({
			theme: 'catppuccin',
			streamingRenderingEnabled: true,
			experimentalSubagentsEnabled: false,
			haikuResearchSubagentsEnabled: false,
			defaultModel: 'opus',
			defaultClaudeCodeModel: 'opus',
			defaultAgent: 'claude',
			preferBatchQueueDelivery: true,
			showTaskPhaseLabels: false,
			projectsV2Enabled: false,
			onboardingDismissedAt: null,
			githubPrPanelEnabled: false,
			scratchPadEnabled: true,
			firstTaskCompletedAt: null,
			firstStructuredWorkflowCompletedAt: null,
			firstInboundCommentReceivedAt: null,
			linearEnabled: false,
			linearNeedsReauth: false,
			effectiveSettings: {
				experimentalSubagentsEnabled: false,
				haikuResearchSubagentsEnabled: false,
			},
			orgSettings: {
				experimentalSubagentsEnabled: false,
				haikuResearchSubagentsEnabled: false,
				linearIntegrationEnabled: false,
				enableCreatingPubliclyShareableLinks: true,
				commitTrackingEnabled: false,
				multiplayerPromptingEnabled: false,
			},
		})
	})

	test('applies server-synced user settings when no recent mutation', () => {
		useSettingsStore.getState().applyServerSettings(makeResponse(), scope)

		const state = useSettingsStore.getState()
		expect(state.theme).toBe('dracula')
		expect(state.experimentalSubagentsEnabled).toBe(true)
		expect(state.haikuResearchSubagentsEnabled).toBe(true)
		expect(state.defaultModel).toBe('sonnet')
		expect(state.defaultClaudeCodeModel).toBe('sonnet')
		expect(state.defaultAgent).toBe('codelayer')
		expect(state.preferBatchQueueDelivery).toBe(false)
		expect(state.showTaskPhaseLabels).toBe(true)
		expect(state.projectsV2Enabled).toBe(true)
		expect(state.githubPrPanelEnabled).toBe(true)
		expect(state.firstTaskCompletedAt).toBe(1_700_000_000_100)
		expect(state.firstStructuredWorkflowCompletedAt).toBe(1_700_000_000_200)
		expect(state.firstInboundCommentReceivedAt).toBe(1_700_000_000_300)
	})

	test('keeps the local value for experiment flags the server has never stored', () => {
		useSettingsStore.getState().applyServerSettings(makeResponse(), scope)

		expect(useSettingsStore.getState().scratchPadEnabled).toBe(true)
	})

	test('skips server-synced user settings inside the mutation guard window', () => {
		useSettingsStore.getState().markMutationInFlight()
		useSettingsStore.getState().applyServerSettings(makeResponse(), scope)

		const state = useSettingsStore.getState()
		// Local optimistic values must be preserved.
		expect(state.theme).toBe('catppuccin')
		expect(state.experimentalSubagentsEnabled).toBe(false)
		expect(state.haikuResearchSubagentsEnabled).toBe(false)
		expect(state.defaultModel).toBe('opus')
		expect(state.defaultClaudeCodeModel).toBe('opus')
		expect(state.defaultAgent).toBe('claude')
		expect(state.preferBatchQueueDelivery).toBe(true)
		expect(state.showTaskPhaseLabels).toBe(false)
		expect(state.projectsV2Enabled).toBe(false)
		expect(state.githubPrPanelEnabled).toBe(false)
		// Server milestones remain authoritative.
		expect(state.firstTaskCompletedAt).toBe(1_700_000_000_100)
		expect(state.firstStructuredWorkflowCompletedAt).toBe(1_700_000_000_200)
		expect(state.firstInboundCommentReceivedAt).toBe(1_700_000_000_300)
	})

	test('applies user settings once the mutation guard has elapsed', () => {
		// A mutation more than MUTATION_GUARD_MS (5s) ago no longer blocks sync.
		useSettingsSyncStore.setState({ lastMutationAt: Date.now() - 6_000 })
		useSettingsStore.getState().applyServerSettings(makeResponse(), scope)

		expect(useSettingsStore.getState().theme).toBe('dracula')
		expect(useSettingsStore.getState().defaultAgent).toBe('codelayer')
	})

	test('updates local streaming rendering preference', () => {
		useSettingsStore.getState().setStreamingRenderingEnabled(false)
		expect(useSettingsStore.getState().streamingRenderingEnabled).toBe(false)

		useSettingsStore.getState().setStreamingRenderingEnabled(true)
		expect(useSettingsStore.getState().streamingRenderingEnabled).toBe(true)
	})

	test('always applies org and effective settings even inside the guard window', () => {
		useSettingsStore.getState().markMutationInFlight()
		useSettingsStore.getState().applyServerSettings(
			makeResponse({
				effective: { experimentalSubagentsEnabled: true, haikuResearchSubagentsEnabled: true },
				orgSettings: { enableCreatingPubliclyShareableLinks: false, linearIntegrationEnabled: true },
			}),
			scope,
		)

		const state = useSettingsStore.getState()
		expect(state.effectiveSettings.experimentalSubagentsEnabled).toBe(true)
		expect(state.effectiveSettings.haikuResearchSubagentsEnabled).toBe(true)
		expect(state.orgSettings.enableCreatingPubliclyShareableLinks).toBe(false)
		expect(state.orgSettings.linearIntegrationEnabled).toBe(true)
		expect(state.orgSettings.multiplayerPromptingEnabled).toBe(true)
	})

	test('persists the last multiplayer prompting duration preset', () => {
		useSettingsStore.getState().setMultiplayerPromptingLastDuration('2h')
		expect(useSettingsStore.getState().multiplayerPromptingLastDuration).toBe('2h')
	})

	test('always applies integration flags even inside the guard window', () => {
		useSettingsStore.getState().markMutationInFlight()
		useSettingsStore.getState().applyServerSettings(
			makeResponse({
				effective: { linearEnabled: true },
				linearNeedsReauth: true,
			}),
			scope,
		)

		const state = useSettingsStore.getState()
		expect(state.linearEnabled).toBe(true)
		expect(state.linearNeedsReauth).toBe(true)
	})

	test('rejects a late response from a previous authentication scope', () => {
		useSettingsStore.getState().applyServerSettings(makeResponse(), 'user-0')

		expect(useSettingsSyncStore.getState().appliedScope).toBeNull()
		expect(useSettingsStore.getState().firstInboundCommentReceivedAt).toBeNull()
	})
})
