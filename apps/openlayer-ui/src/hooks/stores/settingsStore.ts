import {
	type ClaudeEffortLevel,
	type CodexReasoningLevel,
	DEFAULT_CLAUDE_EFFORT,
	DEFAULT_CODEX_REASONING,
} from '@openlayer/ai/config'
import type { ExperimentFlags } from '@openlayer/db/tables/user-settings'
import type { ResolvedTaskWorkflowType } from '@openlayer/schemas/effect/taskconfiguration'
import type { SelectableModelProvider } from '@openlayer/schemas/model-provider'
import type { DiffStyle } from '@openlayer/ui/components/diff-style-provider'
import type { AgentOption } from '@openlayer/ui/constants/agents'
import {
	DEFAULT_XAI_MODEL_ID,
	getModelOptionsForAgentProvider,
	type ModelOption,
	type XaiModelOption,
} from '@openlayer/ui/constants/models'
import type { PermissionsMode } from '@openlayer/ui/constants/permission-modes'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { useSettingsSyncStore } from '@/hooks/stores/settingsSyncStore'
import { getEditorEnvironment } from '@/integrations/desktop/workspace-config'
import {
	LEGACY_CODING_AGENT_SETUP_HOST_ID,
	type CodingAgentSetupAcknowledgements,
	type CodingAgentSetupVariantKey,
} from '@/lib/coding-agent-setup'
import { CONTEXT_WARNING_HIDE_MS } from '@/lib/context-warning'

type SyncForceMode = 'auto' | 'electric' | 'query'
export type EditorType = 'cursor' | 'code' | 'zed' | 'system'
export type ModelType = ModelOption
export type AgentType = AgentOption
export type ProviderType = SelectableModelProvider
export type MultiplayerPromptingDuration = '15m' | '30m' | '1h' | '2h' | '1d' | 'unlimited'
export type ArchiveKeybinding = 'e' | 'mod+e'
export type SendMessageKeybinding = 'enter' | 'mod+enter'
interface SettingsState {
	defaultEditor: EditorType
	showSessionCosts: boolean
	notificationSoundsEnabled: boolean
	notificationVolume: number
	diffStyle: DiffStyle
	diffStyleFullscreen: DiffStyle
	zoomLevel: number
	zoomScrollLockEnabled: boolean
	streamingRenderingEnabled: boolean
	contextWarningEnabled: boolean
	contextWarningHiddenUntil: number | null

	linearEnabled: boolean
	linearNeedsReauth: boolean

	theme: string
	experimentalSubagentsEnabled: boolean
	haikuResearchSubagentsEnabled: boolean
	defaultModel: ModelType
	defaultAgent: AgentType
	preferBatchQueueDelivery: boolean
	showTaskPhaseLabels: boolean
	projectsV2Enabled: boolean
	onboardingDismissedAt: number | null
	firstTaskCompletedAt: number | null
	firstStructuredWorkflowCompletedAt: number | null
	firstInboundCommentReceivedAt: number | null

	defaultClaudeCodeModel: ModelType

	defaultCodelayerProvider: ProviderType
	defaultCodelayerAnthropicModel: ModelType
	defaultCodelayerCopilotModel: ModelType
	defaultCodelayerCodexModel: ModelType
	defaultCodelayerXaiModel: XaiModelOption
	defaultCodelayerFirepassModel: ModelType

	localDaemonEnabled: boolean
	defaultDirectory: string
	launcherV3PermissionsMode: PermissionsMode
	launcherV3WorkflowType: ResolvedTaskWorkflowType
	launcherV3AutoAdvance: boolean

	workflowGraphEnabled: boolean

	codingAgentSetupAcknowledgements: CodingAgentSetupAcknowledgements

	diffViewerEnabled: boolean

	scratchPadEnabled: boolean

	githubPrPanelEnabled: boolean

	useFoldCodingAgent: boolean

	agentCommandDiscoveryEnabled: boolean
	claudeInAppSignInEnabled: boolean
	codexInAppSignInEnabled: boolean
	hostStatsEnabled: boolean

	bypassNudgeSilenced: boolean

	lastNoticedAppVersion: string | null

	fastModeWarningAcknowledged: boolean
	defaultClaudeCodeEffort: ClaudeEffortLevel
	defaultCodelayerAnthropicEffort: ClaudeEffortLevel
	defaultCodelayerCodexEffort: CodexReasoningLevel
	defaultClaudeCodeFastMode: boolean
	defaultCodelayerCodexFastMode: boolean

	confirmBeforeInterruptingSubAgents: boolean

	confirmBeforeDeletingArtifacts: boolean
	multiplayerPromptingLastDuration: MultiplayerPromptingDuration

	forceArchiveAcknowledged: boolean

	archiveKeybinding: ArchiveKeybinding
	sendMessageKeybinding: SendMessageKeybinding

	syncForceMode: SyncForceMode

	effectiveSettings: {
		experimentalSubagentsEnabled: boolean
		haikuResearchSubagentsEnabled: boolean
	}

	orgSettings: {
		experimentalSubagentsEnabled: boolean
		haikuResearchSubagentsEnabled: boolean
		linearIntegrationEnabled: boolean
		enableCreatingPubliclyShareableLinks: boolean
		commitTrackingEnabled: boolean
		multiplayerPromptingEnabled: boolean
	}

	initializeDefaultEditorFromEnv: () => Promise<void>
	setDefaultEditor: (editor: EditorType) => void
	setShowSessionCosts: (show: boolean) => void
	setNotificationSoundsEnabled: (enabled: boolean) => void
	setNotificationVolume: (volume: number) => void
	setDiffStyle: (style: DiffStyle) => void
	setDiffStyleFullscreen: (style: DiffStyle) => void
	setZoomLevel: (level: number) => void
	setZoomScrollLockEnabled: (enabled: boolean) => void
	setStreamingRenderingEnabled: (enabled: boolean) => void
	setContextWarningEnabled: (enabled: boolean) => void
	hideContextWarning: () => void

	setTheme: (theme: string) => void
	setExperimentalSubagentsEnabled: (enabled: boolean) => void
	setHaikuResearchSubagentsEnabled: (enabled: boolean) => void
	setWorkflowGraphEnabled: (enabled: boolean) => void
	setDiffViewerEnabled: (enabled: boolean) => void
	setScratchPadEnabled: (enabled: boolean) => void
	setGithubPrPanelEnabled: (enabled: boolean) => void
	setUseFoldCodingAgent: (enabled: boolean) => void
	setDefaultModel: (model: ModelType) => void
	setDefaultAgent: (agent: AgentType) => void
	setDefaultClaudeCodeModel: (model: ModelType) => void
	setPreferBatchQueueDelivery: (enabled: boolean) => void
	setShowTaskPhaseLabels: (show: boolean) => void
	setProjectsV2Enabled: (enabled: boolean) => void
	setOnboardingDismissedAt: (dismissedAt: number | null) => void
	setDefaultCodelayerProvider: (provider: ProviderType) => void
	setDefaultCodelayerAnthropicModel: (model: ModelType) => void
	setDefaultCodelayerCopilotModel: (model: ModelType) => void
	setDefaultCodelayerCodexModel: (model: ModelType) => void
	setDefaultCodelayerXaiModel: (model: XaiModelOption) => void
	setDefaultCodelayerFirepassModel: (model: ModelType) => void
	setCodingAgentSetupAcknowledged: (
		hostId: string,
		variant: CodingAgentSetupVariantKey,
		acknowledged: boolean,
	) => void
	setLocalDaemonEnabled: (enabled: boolean) => void
	setDefaultDirectory: (dir: string) => void
	setLauncherV3PermissionsMode: (mode: PermissionsMode) => void
	setLauncherV3Workflow: (workflowType: ResolvedTaskWorkflowType, autoAdvance: boolean) => void

	setBypassNudgeSilenced: (silenced: boolean) => void

	setLastNoticedAppVersion: (version: string) => void

	acknowledgeFastModeWarning: () => void
	setFastModeWarningAcknowledged: (acknowledged: boolean) => void
	setDefaultClaudeCodeEffort: (value: ClaudeEffortLevel) => void
	setDefaultCodelayerAnthropicEffort: (value: ClaudeEffortLevel) => void
	setDefaultCodelayerCodexEffort: (value: CodexReasoningLevel) => void
	setDefaultClaudeCodeFastMode: (value: boolean) => void
	setDefaultCodelayerCodexFastMode: (value: boolean) => void

	setConfirmBeforeInterruptingSubAgents: (value: boolean) => void

	setConfirmBeforeDeletingArtifacts: (value: boolean) => void
	setMultiplayerPromptingLastDuration: (value: MultiplayerPromptingDuration) => void

	acknowledgeForceArchive: () => void

	setArchiveKeybinding: (binding: ArchiveKeybinding) => void
	setSendMessageKeybinding: (binding: SendMessageKeybinding) => void

	setSyncForceMode: (mode: SyncForceMode) => void

	markMutationInFlight: () => void
	settleMutation: (response?: Parameters<SettingsState['applyServerSettings']>[0]) => void
	setServerSettingsScope: (scope: string | null) => void

	applyServerSettings: (
		response: {
			effective: {
				experimentalSubagentsEnabled: boolean
				haikuResearchSubagentsEnabled: boolean
				linearEnabled: boolean
			}
			userSettings: {
				theme: string
				experimentalSubagentsEnabled: boolean
				haikuResearchSubagentsEnabled: boolean
				defaultModel: string
				defaultAgent: AgentType
				preferBatchQueueDelivery: boolean
				showTaskPhaseLabels: boolean
				projectsV2Enabled: boolean
				experiments: ExperimentFlags
				firstTaskCompletedAt: number | null
				firstStructuredWorkflowCompletedAt: number | null
				firstInboundCommentReceivedAt: number | null
				onboardingDismissedAt: number | null
			}
			orgSettings: {
				experimentalSubagentsEnabled: boolean
				haikuResearchSubagentsEnabled: boolean
				linearIntegrationEnabled: boolean
				enableCreatingPubliclyShareableLinks: boolean
				commitTrackingEnabled: boolean
				multiplayerPromptingEnabled: boolean
			}
			linearNeedsReauth?: boolean
		},
		scope?: string,
	) => void
}

type PersistedSettingsState = Omit<
	Partial<
		Pick<
			SettingsState,
			| 'defaultEditor'
			| 'showSessionCosts'
			| 'notificationSoundsEnabled'
			| 'notificationVolume'
			| 'diffStyle'
			| 'diffStyleFullscreen'
			| 'zoomLevel'
			| 'zoomScrollLockEnabled'
			| 'streamingRenderingEnabled'
			| 'contextWarningEnabled'
			| 'contextWarningHiddenUntil'
			| 'linearEnabled'
			| 'linearNeedsReauth'
			| 'theme'
			| 'experimentalSubagentsEnabled'
			| 'haikuResearchSubagentsEnabled'
			| 'defaultAgent'
			| 'preferBatchQueueDelivery'
			| 'showTaskPhaseLabels'
			| 'projectsV2Enabled'
			| 'onboardingDismissedAt'
			| 'firstTaskCompletedAt'
			| 'firstStructuredWorkflowCompletedAt'
			| 'firstInboundCommentReceivedAt'
			| 'defaultClaudeCodeModel'
			| 'defaultCodelayerProvider'
			| 'defaultCodelayerAnthropicModel'
			| 'defaultCodelayerCopilotModel'
			| 'defaultCodelayerCodexModel'
			| 'defaultCodelayerXaiModel'
			| 'defaultCodelayerFirepassModel'
			| 'defaultDirectory'
			| 'localDaemonEnabled'
			| 'launcherV3PermissionsMode'
			| 'launcherV3WorkflowType'
			| 'launcherV3AutoAdvance'
			| 'workflowGraphEnabled'
			| 'codingAgentSetupAcknowledgements'
			| 'diffViewerEnabled'
			| 'scratchPadEnabled'
			| 'githubPrPanelEnabled'
			| 'useFoldCodingAgent'
			| 'agentCommandDiscoveryEnabled'
			| 'claudeInAppSignInEnabled'
			| 'codexInAppSignInEnabled'
			| 'hostStatsEnabled'
			| 'bypassNudgeSilenced'
			| 'lastNoticedAppVersion'
			| 'fastModeWarningAcknowledged'
			| 'defaultClaudeCodeEffort'
			| 'defaultCodelayerAnthropicEffort'
			| 'defaultCodelayerCodexEffort'
			| 'defaultClaudeCodeFastMode'
			| 'defaultCodelayerCodexFastMode'
			| 'confirmBeforeInterruptingSubAgents'
			| 'multiplayerPromptingLastDuration'
			| 'forceArchiveAcknowledged'
			| 'archiveKeybinding'
			| 'sendMessageKeybinding'
			| 'syncForceMode'
			| 'effectiveSettings'
			| 'orgSettings'
		>
	>,
	'defaultModel'
> & {
	defaultModel?: string
	defaultCodelayerModel?: ModelType
	codelayerSetupAcknowledged?: boolean
}

const SETTINGS_STORAGE_KEY = 'openlayer-settings'
const CLAUDE_CODE_MODELS = new Set<string>(
	getModelOptionsForAgentProvider({ agent: 'claude', provider: 'anthropic' }).map((model) => model.value),
)

export function resolveInitialClaudeCodeModel(override: string | undefined): ModelType {
	return override && CLAUDE_CODE_MODELS.has(override) ? (override as ModelType) : 'opus'
}

const initialClaudeCodeModel = resolveInitialClaudeCodeModel(
	import.meta.env.VITE_PUBLIC_DEVSTACK_OVERRIDE_DEFAULT_CLAUDE_MODEL,
)

const EDITOR_COMMAND_PATTERN = /(?:^|[\\/])['"]?(code|cursor|zed)['"]?(?:\s|$)/i

export function mapEditorEnvToDefaultEditor(editorEnv: unknown): EditorType | null {
	if (typeof editorEnv !== 'string') return null
	const match = editorEnv.match(EDITOR_COMMAND_PATTERN)
	const command = match?.[1]
	return command ? (command.toLowerCase() as EditorType) : null
}

const REMOVED_OPUS_1M_PICKER_SLUGS = new Set([
	'opus-1m',
	'claude-opus-4-8-1m',
	'claude-opus-4-7-1m',
	'claude-opus-4-8[1m]',
	'claude-opus-4-7[1m]',
])

function resetRemovedOpus1mPickerModels(nextState: PersistedSettingsState) {
	if (nextState.defaultClaudeCodeModel && REMOVED_OPUS_1M_PICKER_SLUGS.has(nextState.defaultClaudeCodeModel)) {
		nextState.defaultClaudeCodeModel = 'opus'
	}
	if (
		nextState.defaultCodelayerAnthropicModel &&
		REMOVED_OPUS_1M_PICKER_SLUGS.has(nextState.defaultCodelayerAnthropicModel)
	) {
		nextState.defaultCodelayerAnthropicModel = 'opus'
	}
	if (nextState.defaultModel && REMOVED_OPUS_1M_PICKER_SLUGS.has(nextState.defaultModel)) {
		nextState.defaultModel = 'opus'
	}
}

export function migrateSettingsState(persistedState: unknown, version: number): PersistedSettingsState {
	const nextState = (persistedState as PersistedSettingsState | undefined) ?? {}

	if (version < 2) {
		if (nextState.defaultModel === 'opus') {
			nextState.defaultModel = 'claude-opus-4-6'
		}
	}
	if (version < 3) {
		const validSlugs = [
			'opus',
			'opus-1m',
			'claude-opus-4-8',
			'claude-opus-4-8-1m',
			'claude-opus-4-7',
			'claude-opus-4-7-1m',
			'claude-opus-4-6',
			'claude-opus-4-6-1m',
			'claude-opus-4-5',
			'sonnet',
			'haiku',
		]
		if (!validSlugs.includes(nextState.defaultModel ?? '')) {
			nextState.defaultModel = 'claude-opus-4-5'
		}
	}
	if (version < 5) {
		const anthropicModel = (nextState.defaultModel || 'claude-opus-4-5') as ModelType
		nextState.defaultClaudeCodeModel = anthropicModel
		nextState.defaultCodelayerProvider = nextState.defaultCodelayerProvider || 'anthropic'
		nextState.defaultCodelayerAnthropicModel = nextState.defaultCodelayerModel || anthropicModel
		nextState.defaultCodelayerCopilotModel = 'gpt-5.4'
		nextState.defaultCodelayerCodexModel = 'gpt-5.5'
		nextState.defaultCodelayerFirepassModel = 'accounts/fireworks/routers/kimi-k2p6-turbo'
		delete nextState.defaultCodelayerModel
	}
	if (version < 32) {
		nextState.defaultCodelayerXaiModel = DEFAULT_XAI_MODEL_ID
	}
	if (version < 6) {
		nextState.syncForceMode = nextState.syncForceMode ?? 'auto'
	}
	if (version < 7) {
		if (nextState.syncForceMode === 'query' || (nextState.syncForceMode as string) === 'secondary') {
			nextState.syncForceMode = 'auto'
		}
	}
	if (version < 9) {
		nextState.workflowGraphEnabled = nextState.workflowGraphEnabled ?? true
	}
	if (version < 10) {
		const previousSilencedValue = (nextState as PersistedSettingsState & { fastModeWarningSilenced?: boolean })
			.fastModeWarningSilenced
		nextState.fastModeWarningAcknowledged = nextState.fastModeWarningAcknowledged ?? previousSilencedValue ?? false
		nextState.defaultClaudeCodeEffort ??= DEFAULT_CLAUDE_EFFORT
		nextState.defaultCodelayerCodexEffort ??= DEFAULT_CODEX_REASONING
		nextState.defaultClaudeCodeFastMode ??= false
		nextState.defaultCodelayerCodexFastMode ??= false
	}
	if (version < 11 && nextState.defaultCodelayerCodexModel === 'gpt-5.4') {
		nextState.defaultCodelayerCodexModel = 'gpt-5.5'
	}
	if (version < 13) {
		resetRemovedOpus1mPickerModels(nextState)
	}
	if (version < 14) {
		delete (nextState as PersistedSettingsState & { alternativeAgentsEnabled?: boolean }).alternativeAgentsEnabled
		if (nextState.defaultCodelayerProvider === 'firepass') {
			nextState.defaultCodelayerProvider = 'codex'
		}
		nextState.codelayerSetupAcknowledged ??= false
		nextState.defaultCodelayerAnthropicEffort ??= DEFAULT_CLAUDE_EFFORT
	}
	if (version < 15) {
		if (nextState.defaultCodelayerProvider === 'copilot') {
			nextState.defaultCodelayerProvider = 'codex'
		}
	}
	if (version < 16) {
		nextState.forceArchiveAcknowledged = nextState.forceArchiveAcknowledged ?? false
		if (nextState.defaultCodelayerCodexModel === 'gpt-5.5') {
			nextState.defaultCodelayerCodexModel = 'gpt-5.6-sol'
		}
	}
	if (version < 18) {
		nextState.diffViewerEnabled = nextState.diffViewerEnabled ?? false
		nextState.effectiveSettings = {
			experimentalSubagentsEnabled: nextState.effectiveSettings?.experimentalSubagentsEnabled ?? true,
			haikuResearchSubagentsEnabled: nextState.effectiveSettings?.haikuResearchSubagentsEnabled ?? false,
		}
	}
	if (version < 19) {
		nextState.defaultCodelayerProvider = 'codex'
	}
	if (version < 21) {
		const legacyState = nextState as PersistedSettingsState & {
			claudeCodeEffectRuntimeEnabled?: boolean
			effectiveSettings?: PersistedSettingsState['effectiveSettings'] & {
				claudeCodeEffectRuntimeEnabled?: boolean
			}
		}
		delete legacyState.claudeCodeEffectRuntimeEnabled
		if (legacyState.effectiveSettings) delete legacyState.effectiveSettings.claudeCodeEffectRuntimeEnabled
	}
	if (version < 27) {
		delete (nextState as PersistedSettingsState & { artifactViewerV2Enabled?: boolean }).artifactViewerV2Enabled
		nextState.scratchPadEnabled ??= false
	}
	if (version < 27) {
		nextState.multiplayerPromptingLastDuration ??= '15m'
	}
	delete (nextState as PersistedSettingsState & { workflowSelectorOverride?: unknown }).workflowSelectorOverride
	delete (nextState as PersistedSettingsState & { workflowSelectorAssignments?: unknown }).workflowSelectorAssignments
	if (version < 26) nextState.launcherV3PermissionsMode ??= 'auto'
	if (version === 26 && nextState.launcherV3PermissionsMode === 'bypass') {
		nextState.launcherV3PermissionsMode = 'auto'
	}
	if (version < 28) {
		nextState.diffViewerEnabled = true
	}
	if (version < 29) {
		nextState.diffViewerEnabled = true
	}
	if (version < 30) {
		nextState.useFoldCodingAgent ??= false
	}
	if (version < 31) {
		nextState.launcherV3WorkflowType ??= 'outline_only'
		nextState.launcherV3AutoAdvance ??= true
	}
	if (version < 39) {
		nextState.agentCommandDiscoveryEnabled ??= true
	}
	if (version < 32) {
		nextState.archiveKeybinding ??= 'mod+e'
		nextState.sendMessageKeybinding ??= 'mod+enter'
	}
	if (version < 33) {
		const legacyAcknowledged = nextState.codelayerSetupAcknowledged === true
		if (legacyAcknowledged) {
			const acknowledgements = nextState.codingAgentSetupAcknowledgements ?? {}
			nextState.codingAgentSetupAcknowledgements = {
				...acknowledgements,
				[LEGACY_CODING_AGENT_SETUP_HOST_ID]: { 'codelayer:codex': true },
			}
		}
		delete (nextState as PersistedSettingsState & { codelayerSetupAcknowledged?: boolean })
			.codelayerSetupAcknowledged
	}
	if (version < 34) {
		if (nextState.githubPrPanelEnabled === undefined) {
			nextState.githubPrPanelEnabled = false
		}
	}
	if (version < 35) {
		if (nextState.projectsV2Enabled === undefined) {
			nextState.projectsV2Enabled = false
		}
	}
	if (version < 38 && nextState.defaultCodelayerCodexModel === 'gpt-5.6-sol') {
		nextState.defaultCodelayerCodexModel = 'gpt-6-astra'
	}
	if (version < 40 && nextState.defaultCodelayerCodexModel === 'gpt-6-astra') {
		nextState.defaultCodelayerCodexModel = 'gpt-6.1-sol'
	}
	if (version < 41) {
		const legacyMinimalist = nextState as PersistedSettingsState & {
			minimalistUiEnabled?: unknown
			minimalistBannersDismissed?: unknown
		}
		delete legacyMinimalist.minimalistUiEnabled
		delete legacyMinimalist.minimalistBannersDismissed
	}
	if (version < 42) {
		const graduatedExperiments = nextState as PersistedSettingsState & {
			roundedCornersEnabled?: unknown
			thinkingVerbsDisabled?: unknown
		}
		delete graduatedExperiments.roundedCornersEnabled
		delete graduatedExperiments.thinkingVerbsDisabled
	}
	if (version < 43) {
		// Workspace setup always runs in the daemon now, so this switch no longer did anything.
		delete (nextState as PersistedSettingsState & { daemonDrivenWorkspaceSetupEnabled?: unknown })
			.daemonDrivenWorkspaceSetupEnabled
	}
	const legacyPromptFirst = nextState as PersistedSettingsState & {
		promptFirstTaskCreationAssignment?: unknown
		promptFirstTaskCreationAssignments?: unknown
		promptFirstTaskCreationOverride?: unknown
	}
	delete legacyPromptFirst.promptFirstTaskCreationAssignment
	delete legacyPromptFirst.promptFirstTaskCreationAssignments
	delete legacyPromptFirst.promptFirstTaskCreationOverride

	return nextState
}

export const useSettingsStore = create<SettingsState>()(
	persist(
		(set, get) => ({
			defaultEditor: 'code',
			showSessionCosts: false,
			notificationSoundsEnabled: true,
			notificationVolume: 0.2,
			diffStyle: 'unified' as DiffStyle,
			diffStyleFullscreen: 'split' as DiffStyle,
			zoomLevel: 1,
			zoomScrollLockEnabled: true,
			streamingRenderingEnabled: true,
			contextWarningEnabled: true,
			contextWarningHiddenUntil: null,

			linearEnabled: false,
			linearNeedsReauth: false,

			theme: 'vercel-dark-vscode',
			experimentalSubagentsEnabled: true,
			haikuResearchSubagentsEnabled: false,
			defaultModel: initialClaudeCodeModel,
			defaultAgent: 'claude' as const,
			preferBatchQueueDelivery: true,
			showTaskPhaseLabels: false,
			projectsV2Enabled: false,
			onboardingDismissedAt: null,
			firstTaskCompletedAt: null,
			firstStructuredWorkflowCompletedAt: null,
			firstInboundCommentReceivedAt: null,
			defaultClaudeCodeModel: initialClaudeCodeModel,
			defaultCodelayerProvider: 'codex' as const,
			defaultCodelayerAnthropicModel: 'claude-opus-4-5' as const,
			defaultCodelayerCopilotModel: 'gpt-5.4' as const,
			defaultCodelayerCodexModel: 'gpt-6.1-sol' as const,
			defaultCodelayerXaiModel: DEFAULT_XAI_MODEL_ID,
			defaultCodelayerFirepassModel: 'accounts/fireworks/routers/kimi-k2p6-turbo' as const,
			defaultDirectory: '~/',
			localDaemonEnabled: true,
			launcherV3PermissionsMode: 'auto',
			launcherV3WorkflowType: 'outline_only',
			launcherV3AutoAdvance: true,
			workflowGraphEnabled: true,
			codingAgentSetupAcknowledgements: {},
			diffViewerEnabled: true,
			scratchPadEnabled: false,
			githubPrPanelEnabled: false,
			useFoldCodingAgent: false,
			agentCommandDiscoveryEnabled: true,
			claudeInAppSignInEnabled: false,
			codexInAppSignInEnabled: false,
			hostStatsEnabled: false,
			bypassNudgeSilenced: false,
			lastNoticedAppVersion: null,
			fastModeWarningAcknowledged: false,
			defaultClaudeCodeEffort: DEFAULT_CLAUDE_EFFORT,
			defaultCodelayerAnthropicEffort: DEFAULT_CLAUDE_EFFORT,
			defaultCodelayerCodexEffort: DEFAULT_CODEX_REASONING,
			defaultClaudeCodeFastMode: false,
			defaultCodelayerCodexFastMode: false,
			confirmBeforeInterruptingSubAgents: true,
			confirmBeforeDeletingArtifacts: true,
			multiplayerPromptingLastDuration: '15m',
			forceArchiveAcknowledged: false,
			archiveKeybinding: 'mod+e',
			sendMessageKeybinding: 'mod+enter',
			syncForceMode: 'auto',
			effectiveSettings: {
				experimentalSubagentsEnabled: true,
				haikuResearchSubagentsEnabled: false,
			},
			orgSettings: {
				experimentalSubagentsEnabled: true,
				haikuResearchSubagentsEnabled: true,
				linearIntegrationEnabled: false,
				enableCreatingPubliclyShareableLinks: true,
				commitTrackingEnabled: false,
				multiplayerPromptingEnabled: false,
			},

			initializeDefaultEditorFromEnv: async () => {
				if (localStorage.getItem(SETTINGS_STORAGE_KEY)) return
				const defaultEditor = mapEditorEnvToDefaultEditor(await getEditorEnvironment())
				if (defaultEditor) set({ defaultEditor })
			},
			setDefaultEditor: (editor) => set({ defaultEditor: editor }),
			setShowSessionCosts: (show) => set({ showSessionCosts: show }),
			setNotificationSoundsEnabled: (enabled) => set({ notificationSoundsEnabled: enabled }),
			setNotificationVolume: (volume) => set({ notificationVolume: volume }),
			setDiffStyle: (style) => set({ diffStyle: style }),
			setDiffStyleFullscreen: (style) => set({ diffStyleFullscreen: style }),
			setZoomLevel: (level) => set({ zoomLevel: level }),
			setZoomScrollLockEnabled: (enabled) => set({ zoomScrollLockEnabled: enabled }),
			setStreamingRenderingEnabled: (enabled) => set({ streamingRenderingEnabled: enabled }),
			setContextWarningEnabled: (enabled) =>
				set({ contextWarningEnabled: enabled, contextWarningHiddenUntil: null }),
			hideContextWarning: () => set({ contextWarningHiddenUntil: Date.now() + CONTEXT_WARNING_HIDE_MS }),

			setTheme: (theme) => set({ theme }),
			setExperimentalSubagentsEnabled: (enabled) => set({ experimentalSubagentsEnabled: enabled }),
			setHaikuResearchSubagentsEnabled: (enabled) => set({ haikuResearchSubagentsEnabled: enabled }),
			setWorkflowGraphEnabled: (enabled) => set({ workflowGraphEnabled: enabled }),
			setDiffViewerEnabled: (enabled) => set({ diffViewerEnabled: enabled }),
			setScratchPadEnabled: (enabled) => set({ scratchPadEnabled: enabled }),
			setGithubPrPanelEnabled: (enabled) => set({ githubPrPanelEnabled: enabled }),
			setUseFoldCodingAgent: (enabled) => set({ useFoldCodingAgent: enabled }),
			setDefaultModel: (model) => set({ defaultModel: model }),
			setDefaultAgent: (agent) => set({ defaultAgent: agent }),
			setDefaultClaudeCodeModel: (model) => set({ defaultClaudeCodeModel: model }),
			setPreferBatchQueueDelivery: (enabled) => set({ preferBatchQueueDelivery: enabled }),
			setShowTaskPhaseLabels: (show) => set({ showTaskPhaseLabels: show }),
			setProjectsV2Enabled: (enabled) => set({ projectsV2Enabled: enabled }),
			setOnboardingDismissedAt: (dismissedAt) => set({ onboardingDismissedAt: dismissedAt }),
			setDefaultCodelayerProvider: (provider) => set({ defaultCodelayerProvider: provider }),
			setDefaultCodelayerAnthropicModel: (model) => set({ defaultCodelayerAnthropicModel: model }),
			setDefaultCodelayerCopilotModel: (model) => set({ defaultCodelayerCopilotModel: model }),
			setDefaultCodelayerCodexModel: (model) => set({ defaultCodelayerCodexModel: model }),
			setDefaultCodelayerXaiModel: (model) => set({ defaultCodelayerXaiModel: model }),
			setDefaultCodelayerFirepassModel: (model) => set({ defaultCodelayerFirepassModel: model }),
			setCodingAgentSetupAcknowledged: (hostId, variant, acknowledged) =>
				set((state) => ({
					codingAgentSetupAcknowledgements: {
						...state.codingAgentSetupAcknowledgements,
						[hostId]: {
							...state.codingAgentSetupAcknowledgements[hostId],
							[variant]: acknowledged,
						},
					},
				})),
			setLocalDaemonEnabled: (enabled) => set({ localDaemonEnabled: enabled }),
			setDefaultDirectory: (dir) => set({ defaultDirectory: dir }),
			setLauncherV3PermissionsMode: (mode) => set({ launcherV3PermissionsMode: mode }),
			setLauncherV3Workflow: (workflowType, autoAdvance) =>
				set({ launcherV3WorkflowType: workflowType, launcherV3AutoAdvance: autoAdvance }),
			setBypassNudgeSilenced: (silenced) => set({ bypassNudgeSilenced: silenced }),
			setLastNoticedAppVersion: (version) => set({ lastNoticedAppVersion: version }),
			acknowledgeFastModeWarning: () => set({ fastModeWarningAcknowledged: true }),
			setFastModeWarningAcknowledged: (acknowledged) => set({ fastModeWarningAcknowledged: acknowledged }),
			setDefaultClaudeCodeEffort: (value) => set({ defaultClaudeCodeEffort: value }),
			setDefaultCodelayerAnthropicEffort: (value) => set({ defaultCodelayerAnthropicEffort: value }),
			setDefaultCodelayerCodexEffort: (value) => set({ defaultCodelayerCodexEffort: value }),
			setDefaultClaudeCodeFastMode: (value) => set({ defaultClaudeCodeFastMode: value }),
			setDefaultCodelayerCodexFastMode: (value) => set({ defaultCodelayerCodexFastMode: value }),
			setConfirmBeforeInterruptingSubAgents: (value) => set({ confirmBeforeInterruptingSubAgents: value }),
			setConfirmBeforeDeletingArtifacts: (value) => set({ confirmBeforeDeletingArtifacts: value }),
			setMultiplayerPromptingLastDuration: (value) => set({ multiplayerPromptingLastDuration: value }),
			acknowledgeForceArchive: () => set({ forceArchiveAcknowledged: true }),
			setArchiveKeybinding: (binding) => set({ archiveKeybinding: binding }),
			setSendMessageKeybinding: (binding) => set({ sendMessageKeybinding: binding }),
			setSyncForceMode: (mode) => set({ syncForceMode: mode }),
			markMutationInFlight: () => useSettingsSyncStore.setState({ lastMutationAt: Date.now() }),
			settleMutation: (response) => {
				useSettingsSyncStore.setState({ lastMutationAt: 0 })
				if (response) get().applyServerSettings(response)
			},
			setServerSettingsScope: (scope) => {
				if (useSettingsSyncStore.getState().requestedScope === scope) return
				useSettingsSyncStore.setState({ requestedScope: scope, appliedScope: null })
			},
			applyServerSettings: (response, scope) => {
				const sync = useSettingsSyncStore.getState()
				if (scope !== undefined && scope !== sync.requestedScope) return
				const MUTATION_GUARD_MS = 5_000
				const skipServerSyncedFields = Date.now() - sync.lastMutationAt < MUTATION_GUARD_MS
				const serverDefaultModel = (response.userSettings.defaultModel as ModelType) ?? 'opus'

				const settings: Partial<SettingsState> = {
					effectiveSettings: {
						experimentalSubagentsEnabled: response.effective.experimentalSubagentsEnabled,
						haikuResearchSubagentsEnabled: response.effective.haikuResearchSubagentsEnabled,
					},
					orgSettings: {
						experimentalSubagentsEnabled: response.orgSettings.experimentalSubagentsEnabled,
						haikuResearchSubagentsEnabled: response.orgSettings.haikuResearchSubagentsEnabled,
						linearIntegrationEnabled: response.orgSettings.linearIntegrationEnabled,
						enableCreatingPubliclyShareableLinks: response.orgSettings.enableCreatingPubliclyShareableLinks,
						commitTrackingEnabled: response.orgSettings.commitTrackingEnabled,
						multiplayerPromptingEnabled: response.orgSettings.multiplayerPromptingEnabled,
					},
					linearEnabled: response.effective.linearEnabled,
				}
				if (scope !== undefined) {
					settings.firstTaskCompletedAt = response.userSettings.firstTaskCompletedAt
					settings.firstStructuredWorkflowCompletedAt =
						response.userSettings.firstStructuredWorkflowCompletedAt
					settings.firstInboundCommentReceivedAt = response.userSettings.firstInboundCommentReceivedAt
				}
				if (!skipServerSyncedFields) {
					settings.theme = response.userSettings.theme
					settings.experimentalSubagentsEnabled = response.userSettings.experimentalSubagentsEnabled
					settings.haikuResearchSubagentsEnabled = response.userSettings.haikuResearchSubagentsEnabled
					settings.defaultModel = serverDefaultModel
					settings.defaultClaudeCodeModel = serverDefaultModel
					settings.defaultAgent = (response.userSettings.defaultAgent as AgentType) ?? 'claude'
					settings.preferBatchQueueDelivery = response.userSettings.preferBatchQueueDelivery ?? true
					settings.showTaskPhaseLabels = response.userSettings.showTaskPhaseLabels ?? false
					settings.projectsV2Enabled = response.userSettings.projectsV2Enabled
					if (scope !== undefined)
						settings.onboardingDismissedAt = response.userSettings.onboardingDismissedAt
					Object.assign(settings, response.userSettings.experiments)
				}
				if (response.linearNeedsReauth !== undefined) {
					settings.linearNeedsReauth = response.linearNeedsReauth
				}
				set(settings)
				if (scope !== undefined) useSettingsSyncStore.setState({ appliedScope: scope })
			},
		}),
		{
			name: SETTINGS_STORAGE_KEY,
			version: 43,
			migrate: migrateSettingsState,
			partialize: (state) => ({
				defaultEditor: state.defaultEditor,
				showSessionCosts: state.showSessionCosts,
				notificationSoundsEnabled: state.notificationSoundsEnabled,
				notificationVolume: state.notificationVolume,
				diffStyle: state.diffStyle,
				diffStyleFullscreen: state.diffStyleFullscreen,
				zoomLevel: state.zoomLevel,
				zoomScrollLockEnabled: state.zoomScrollLockEnabled,
				streamingRenderingEnabled: state.streamingRenderingEnabled,
				contextWarningEnabled: state.contextWarningEnabled,
				contextWarningHiddenUntil: state.contextWarningHiddenUntil,
				linearEnabled: state.linearEnabled,
				linearNeedsReauth: state.linearNeedsReauth,
				theme: state.theme,
				experimentalSubagentsEnabled: state.experimentalSubagentsEnabled,
				haikuResearchSubagentsEnabled: state.haikuResearchSubagentsEnabled,
				defaultModel: state.defaultModel,
				defaultAgent: state.defaultAgent,
				preferBatchQueueDelivery: state.preferBatchQueueDelivery,
				showTaskPhaseLabels: state.showTaskPhaseLabels,
				projectsV2Enabled: state.projectsV2Enabled,
				onboardingDismissedAt: state.onboardingDismissedAt,
				firstTaskCompletedAt: state.firstTaskCompletedAt,
				firstStructuredWorkflowCompletedAt: state.firstStructuredWorkflowCompletedAt,
				firstInboundCommentReceivedAt: state.firstInboundCommentReceivedAt,
				defaultClaudeCodeModel: state.defaultClaudeCodeModel,
				defaultCodelayerProvider: state.defaultCodelayerProvider,
				defaultCodelayerAnthropicModel: state.defaultCodelayerAnthropicModel,
				defaultCodelayerCopilotModel: state.defaultCodelayerCopilotModel,
				defaultCodelayerCodexModel: state.defaultCodelayerCodexModel,
				defaultCodelayerXaiModel: state.defaultCodelayerXaiModel,
				defaultCodelayerFirepassModel: state.defaultCodelayerFirepassModel,
				defaultDirectory: state.defaultDirectory,
				localDaemonEnabled: state.localDaemonEnabled,
				launcherV3PermissionsMode: state.launcherV3PermissionsMode,
				launcherV3WorkflowType: state.launcherV3WorkflowType,
				launcherV3AutoAdvance: state.launcherV3AutoAdvance,
				workflowGraphEnabled: state.workflowGraphEnabled,
				codingAgentSetupAcknowledgements: state.codingAgentSetupAcknowledgements,
				diffViewerEnabled: state.diffViewerEnabled,
				scratchPadEnabled: state.scratchPadEnabled,
				githubPrPanelEnabled: state.githubPrPanelEnabled,
				useFoldCodingAgent: state.useFoldCodingAgent,
				agentCommandDiscoveryEnabled: state.agentCommandDiscoveryEnabled,
				claudeInAppSignInEnabled: state.claudeInAppSignInEnabled,
				codexInAppSignInEnabled: state.codexInAppSignInEnabled,
				hostStatsEnabled: state.hostStatsEnabled,
				bypassNudgeSilenced: state.bypassNudgeSilenced,
				lastNoticedAppVersion: state.lastNoticedAppVersion,
				fastModeWarningAcknowledged: state.fastModeWarningAcknowledged,
				defaultClaudeCodeEffort: state.defaultClaudeCodeEffort,
				defaultCodelayerAnthropicEffort: state.defaultCodelayerAnthropicEffort,
				defaultCodelayerCodexEffort: state.defaultCodelayerCodexEffort,
				defaultClaudeCodeFastMode: state.defaultClaudeCodeFastMode,
				defaultCodelayerCodexFastMode: state.defaultCodelayerCodexFastMode,
				confirmBeforeInterruptingSubAgents: state.confirmBeforeInterruptingSubAgents,
				confirmBeforeDeletingArtifacts: state.confirmBeforeDeletingArtifacts,
				multiplayerPromptingLastDuration: state.multiplayerPromptingLastDuration,
				forceArchiveAcknowledged: state.forceArchiveAcknowledged,
				archiveKeybinding: state.archiveKeybinding,
				sendMessageKeybinding: state.sendMessageKeybinding,
				syncForceMode: state.syncForceMode,
				effectiveSettings: state.effectiveSettings,
				orgSettings: state.orgSettings,
			}),
		},
	),
)
