import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { createOpenAI } from '@ai-sdk/openai'
import type { AgentState } from '@humanlayer/agentlayer-core'
import { createSkillTool, sanitizeStateForPersistence, startState, userMessage } from '@humanlayer/agentlayer-core'
import { type AuthInfo, ensureFileAuthStore } from '@humanlayer/agentlayer-provider-auth'
import {
	createCodelayerAgent,
	DEFAULT_MODELS,
	type ProviderType,
	type ResolveModelContext,
	resolveModel,
} from '@humanlayer/codelayer'
import { isEffortSupported } from '@openlayer/ai/config'
import type { Task } from '@openlayer/db/tables/tasks'
import type { WorkspaceView } from '@openlayer/db/utils/workspace-view'
import type { TaskWorkflowType, WorktreeTiming } from '@openlayer/schemas/effect/taskconfiguration'
import { modelMessageSchema, type LanguageModel } from 'ai'
import dedent from 'dedent'
import { Effect, Option } from 'effect'
import z from 'zod/v4'

import { hostModelCatalogSnapshot } from '@/effects/services/host-model-catalog/host-model-catalog.service'
import { resolveSessionWorkspaceView } from '@/effects/services/task-workspace-context/resolve-session-workspace-view'
import { getArtifactSymlinkPath, setupArtifactPaths } from '@/lib/artifact-paths'
import { loadConfiguredRepoContext } from '@/lib/configured-repos/service'
import { commitAttributionEnv } from '@/lib/git/commit-attribution'
import { renderSessionInformation } from '@/lib/session-information'
import type { ISyncManager } from '@/lib/sync-service'
import { normalizePath } from '@/lib/utils'
import { isInGitWorktree } from '@/lib/workspace/detect-worktree'
import { PROJECT_WORKSPACE_SOURCE_PATH } from '@/lib/workspace/project-workspace-view'
import {
	expandedWorkspaceBaseDirectory,
	renderWorkspaceInformation,
	renderWorkspaceSetupProgress,
	workspaceRepoDirectories,
} from '@/lib/workspace/render-workspace-information'
import { logger } from '@/logger'
import { ensureOpenlayerPluginOnDisk, ensureRpiPluginOnDisk } from '@/plugins/ensure-plugin'

import { loadEffectiveSettings } from '../claudecode/effective-settings'
import { handleInterruptOutcome, subscribeToSessionInterrupt } from '../claudecode/interrupts'
import { createOpenlayerTools } from '../shared/openlayer-tools'
import { type ForkMeta, runSession, type SessionContext } from '../shared/run-session'
import { createDaemonCodexDiagnostics } from './codex-diagnostics'
import {
	type CodexSkillDiscoveryDiagnostic,
	discoverBundledRpiSkills,
	discoverCodexSkills,
} from './codex-skill-discovery'
import { processCodelayerEvents } from './events'
import {
	createCodelayerApprovalHook,
	createCodelayerArtifactReadSyncHook,
	createCodelayerArtifactSyncHook,
	createCodelayerWorkflowRoutingHook,
} from './hooks'
import { createCodelayerCommitAttributionHook } from './hooks/commit-attribution-hook'
import { createCodelayerTaskDiffCaptureHook } from './hooks/task-diff-capture-hook'
import { getResearchSubagentModelId } from './research-model-routing'
import { RAW_TOTAL_KEY, toConventionalTokenMap, toUsageEventTokenMap } from './token-usage'

type OpenlayerCodelayerProviderType = ProviderType | 'firepass'
type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
type AnthropicEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const FIREWORKS_MODEL_ID = 'accounts/fireworks/routers/kimi-k2p5-turbo'
const OPENLAYER_DEFAULT_MODELS: Record<OpenlayerCodelayerProviderType, string> = {
	...DEFAULT_MODELS,
	firepass: FIREWORKS_MODEL_ID,
}

function isCodexReasoningEffort(value: string | null | undefined): value is CodexReasoningEffort {
	return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max'
}

function isAnthropicEffort(value: string | null | undefined): value is AnthropicEffort {
	return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max'
}

function isSupportedSessionEffort(
	provider: OpenlayerCodelayerProviderType,
	modelId: string,
	effort: string | null | undefined,
): boolean {
	return isEffortSupported('codelayer', provider, modelId, effort)
}

function apiKeyFromAuth(auth: AuthInfo | undefined): string | undefined {
	return auth?.kind === 'api' ? auth.apiKey : undefined
}

function isWorkflowType(value: string | null | undefined): value is TaskWorkflowType {
	return value === 'rpi' || value === 'outline_only' || value === 'prd_tdd' || value === 'oneshot'
}

function isWorktreeTiming(value: string | null | undefined): value is WorktreeTiming {
	return value === 'now' || value === 'later' || value === 'never'
}

const persistedAgentStateSchema = z.object({ messages: modelMessageSchema.array() }).loose()

function parsePersistedAgentState(value: unknown): AgentState | null {
	const state = persistedAgentStateSchema.safeParse(value)
	return state.success ? state.data : null
}

function encodeAgentState(state: AgentState): { [Key in keyof AgentState]: AgentState[Key] } {
	const encoded: { [Key in keyof AgentState]: AgentState[Key] } = {
		messages: state.messages,
	}
	if (state.pendingToolCalls !== undefined) encoded.pendingToolCalls = state.pendingToolCalls
	if (state.approvalHistory !== undefined) encoded.approvalHistory = state.approvalHistory
	if (state.toolState !== undefined) encoded.toolState = state.toolState
	if (state.subAgents !== undefined) encoded.subAgents = state.subAgents
	if (state.terminalChildren !== undefined) encoded.terminalChildren = state.terminalChildren
	if (state.compaction !== undefined) encoded.compaction = state.compaction
	if (state.contextWindowTokens !== undefined) encoded.contextWindowTokens = state.contextWindowTokens
	return encoded
}

async function resolveFireworksApiKey(): Promise<string> {
	if (process.env.FIREWORKS_API_KEY) return process.env.FIREWORKS_API_KEY

	const authStore = await ensureFileAuthStore()
	const authValue = apiKeyFromAuth(await authStore.get('fireworks'))
	if (authValue) return authValue

	throw new Error('Missing FIREWORKS_API_KEY or auth for provider: fireworks. Set it before running codelayer.')
}

async function resolveOpenlayerModel(
	provider: OpenlayerCodelayerProviderType,
	modelId: string,
	context?: ResolveModelContext,
): Promise<LanguageModel> {
	if (provider === 'firepass') {
		const fireworks = createOpenAI({
			apiKey: await resolveFireworksApiKey(),
			baseURL: 'https://api.fireworks.ai/inference/v1',
		})
		return fireworks.chat(modelId)
	}

	return resolveModel(provider, modelId, context)
}

export async function executeCodelayer(
	ctx: SessionContext,
	resumeSessionId?: string,
	forkMeta?: ForkMeta,
): Promise<void> {
	const { session, services, interruptState } = ctx
	const cwd = normalizePath(session.working_directory)

	const provider = (session.provider ?? 'anthropic') as OpenlayerCodelayerProviderType
	const modelId = session.model ?? OPENLAYER_DEFAULT_MODELS[provider]
	const codexDiagnostics = provider === 'codex' ? createDaemonCodexDiagnostics(session.id, modelId) : undefined
	const resolveModelContext = codexDiagnostics ? { codexDiagnostics } : undefined
	const model = await resolveOpenlayerModel(provider, modelId, resolveModelContext)
	const hostModelCatalog = Option.getOrUndefined(await services.daemonRuntime.runPromise(hostModelCatalogSnapshot))
	const researchSubagentModelId = getResearchSubagentModelId(provider, modelId, hostModelCatalog)
	const researchSubagentModel = researchSubagentModelId
		? researchSubagentModelId === modelId
			? model
			: await resolveOpenlayerModel('codex', researchSubagentModelId, resolveModelContext)
		: undefined
	const sessionEffort = isSupportedSessionEffort(provider, modelId, session.effort) ? session.effort : null

	const effectiveSettings = await services.daemonRuntime.runPromise(loadEffectiveSettings)

	let artifactSync: { readonly manager: ISyncManager; readonly taskId: string } | undefined
	let ticketId: string | null = null
	let ticketProvider: string | null = null
	let taskSlug: string | null = null
	let taskRecord: Task | undefined
	let workflowType: TaskWorkflowType | null = null
	let worktreeTiming: WorktreeTiming | null = null
	let workspaceView: WorkspaceView | null = null
	let workspaceSetupProgress: string | null = null
	if (session.task_id) {
		const taskSync = await services.syncService.ensureTaskSync(session.task_id, cwd)
		artifactSync = { manager: taskSync.createSessionManager(session.id), taskId: session.task_id }

		taskRecord = services.collections.tasks.toArray.find((t) => t.id === session.task_id)
		ticketId = taskRecord?.ticket_id ?? null
		ticketProvider = taskRecord?.ticket_provider ?? null
		taskSlug = taskRecord?.slug ?? taskSync.getTaskSlug()
		workflowType = isWorkflowType(taskRecord?.workflow_type) ? taskRecord.workflow_type : null
		worktreeTiming = isWorktreeTiming(taskRecord?.worktree_timing) ? taskRecord.worktree_timing : null
		const workspaceResolution = taskRecord
			? await services.daemonRuntime.runPromise(
					resolveSessionWorkspaceView({
						task: taskRecord,
						hostId: session.host_id,
						setupRows: services.collections.workspaceSetup.toArray,
						freshness: 'launch',
					}),
				)
			: null
		workspaceView = workspaceResolution?.view ?? null
		const setupRow = services.collections.workspaceSetup.toArray.find(
			(row) => row.task_id === session.task_id && row.host_id === session.host_id,
		)
		workspaceSetupProgress =
			workspaceResolution?.setupProgress ??
			(taskRecord?.workspace_spec && setupRow?.workspace_setup_state
				? renderWorkspaceSetupProgress(
						setupRow.workspace_setup_state,
						setupRow.error ?? null,
						taskRecord.workspace_spec,
					)
				: null)

		// Independent of the sync manager: new worktrees and cached contexts can have a different cwd.
		if (taskSlug) {
			await setupArtifactPaths(cwd, session.task_id, taskSlug, services.daemonRuntime)
		}
	}

	const sessionIsInWorktree = await isInGitWorktree(cwd)

	const systemPromptAdditions: string[] = [
		dedent`
			When you are writing markdown artifacts and/or inline markdown blocks in the chat, do not add line breaks for the purposes of simulating line wrapping - the artifact viewer and chat renderer wrap lines automatically.
			Keep structural line breaks for paragraphs, headings, lists, tables, and fenced code blocks (including Mermaid diagrams).

			When writing markdown documents or sending messages to the user, mermaid blocks with \`\`\`mermaid will render as diagrams for the user. The UI is themed so do not use custom colors or styles in mermaid diagrams.
		`,
		renderSessionInformation(session, taskRecord),
	]

	if (taskSlug) {
		const artifactPath = getArtifactSymlinkPath(cwd, taskSlug)
		systemPromptAdditions.push(dedent`
			<artifacts_directory_information>
				Your task artifacts directory is: ${artifactPath}

				If the user requests an rpi: skill and doesn't mention a file, check here first.
				If the user asks you to continue work on a task / design discussion / plan or other task and doesn't mention a file, check here first.

				**Important**: this directory, ${artifactPath}, is a **symlink**. You can only list files in it using the 'ls -La' command, not with List or Glob or Grep.
				You **must not** use 'ls -la' as that will show you the symlink target, which is irrelevant.
				You should read and write files in this directory as though they were normal files.
				You **may not** attempt to write/edit directly using the symlink's target. You **must** write them across the symlink.
				**IMPORTANT**: you MUST NOT ever edit artifacts with the Bash tool using python, node, sed, or other CLI utilities. Artifacts may only be edited using the apply patch tool. Otherwise the user will not be able to see the changes.


				When conversing with the user or writing markdown artifacts, you can inline artifact previews (HTML, images, etc.; not Markdown) using:
				\`\`\`task-artifact
				${artifactPath}/filename.html
				\`\`\`
				Note: The artifact file must be written to the task directory first. This syntax works both in conversation messages and in markdown documents you write to the task directory.
				Note: Do not use task-artifact fenced blocks for Markdown artifacts. To reference a Markdown artifact, tell the user the artifact file name and that it is available in the Artifacts tab of the sidebar.
				Note: To show an image, save it here (Bash is fine) and embed it with ![alt](${artifactPath}/image.png). Images elsewhere, like /tmp, won't display.
				Note: Write each HTML mockup as one self-contained file that renders without a browser: CSS in one <style> block, inline SVG, no JavaScript, no external URLs (data: URLs are fine). Avoid border-collapse: collapse, writing-mode, text-overflow: ellipsis, native checkboxes and radios, and <use> pointing into another <svg>. Give tables table-layout: fixed with <col> widths, and space inline pieces with inline-block or gap.
			</artifacts_directory_information>
		`)
	}

	const isMultiRepoWorkspace = (workspaceView?.repos.length ?? 0) > 1
	if (workspaceView && isMultiRepoWorkspace) {
		systemPromptAdditions.push(
			renderWorkspaceInformation(workspaceView, cwd, expandedWorkspaceBaseDirectory(workspaceView)),
		)
	}
	if (workspaceSetupProgress) systemPromptAdditions.push(workspaceSetupProgress)

	const workspaceDirectories =
		workspaceView && isMultiRepoWorkspace ? workspaceRepoDirectories(workspaceView, cwd) : undefined
	const configuredRepositoryInput: Parameters<typeof loadConfiguredRepoContext>[0] = workspaceDirectories
		? {
				cwd,
				sessionId: session.id,
				workspaceDirectories,
			}
		: { cwd, sessionId: session.id }
	if (workspaceDirectories && workspaceView?.source === 'project_workspace') {
		configuredRepositoryInput.workspaceSourcePath = PROJECT_WORKSPACE_SOURCE_PATH
	}
	const configuredRepoContext = await loadConfiguredRepoContext(configuredRepositoryInput).catch(() => {
		const safeError = new Error('Configured repository discovery failed')
		safeError.name = 'ConfiguredRepoDiscoveryError'
		logger.error(
			{
				sessionId: session.id,
				discoveryStage: 'catalog',
				sourceKind: 'configured',
				errorCode: 'configured_repo_discovery_failed',
				path: cwd,
			},
			'Failed to load configured repo context; continuing without it',
		)
		return {
			launchRoot: cwd,
			configSources: [],
			additionalDirectories: [],
			configuredRepos: [],
			diagnostics: [
				{
					stage: 'root' as const,
					sourceKind: 'configured' as const,
					path: cwd,
					code: 'path_inspection_failed' as const,
					message: 'Configured repository discovery failed',
				},
			],
		}
	})
	const configuredRepoDiagnostics = configuredRepoContext.diagnostics ?? []
	logger.info(
		{
			sessionId: session.id,
			discovery: 'configured-repos',
			configuredRootCount: configuredRepoContext.configuredRepos.length,
			diagnosticCount: configuredRepoDiagnostics.length,
			diagnostics: configuredRepoDiagnostics,
		},
		'Configured repo discovery complete',
	)
	systemPromptAdditions.push(
		...configuredRepoContext.configuredRepos
			.map((repo) => repo.instructionPrompt)
			.filter((value): value is string => Boolean(value)),
	)

	const rpiPluginPath = await ensureRpiPluginOnDisk()
	const bundledRpiRoot = join(rpiPluginPath, 'skills')
	const openlayerPluginPath = await ensureOpenlayerPluginOnDisk()
	const bundledOpenlayerRoot = join(openlayerPluginPath, 'skills')
	const configuredRepoRoots = configuredRepoContext.configuredRepos.map((repo) => repo.root)
	let skillTool: ReturnType<typeof createSkillTool>
	try {
		const discovery = await discoverCodexSkills({
			cwd,
			home: process.env.HOME,
			codexHome: process.env.CODEX_HOME,
			bundledRpiRoot,
			bundledOpenlayerRoot,
			configuredRepoRoots,
		})
		skillTool = createSkillTool({ skills: discovery.skills })
		logger.info(
			{
				sessionId: session.id,
				configuredRepoCount: configuredRepoRoots.length,
				sources: discovery.sources,
				summary: discovery.summary,
			},
			'Loaded Codex skill catalog for CodeLayer agent',
		)
	} catch {
		const canonicalCwd = await realpath(cwd).catch(() => resolve(cwd))
		const catalogDiagnostic: CodexSkillDiscoveryDiagnostic = {
			stage: 'catalog',
			sourceKind: 'catalog',
			path: canonicalCwd,
			code: 'catalog_discovery_failed',
			message: 'Codex skill catalog discovery failed',
		}
		const safeError = new Error(catalogDiagnostic.message)
		safeError.name = 'CodexSkillDiscoveryError'
		logger.error(
			{
				sessionId: session.id,
				discoveryStage: 'catalog',
				sourceKind: 'catalog',
				errorCode: catalogDiagnostic.code,
			},
			'Failed to discover Codex skills; using bundled RPI fallback',
		)
		const fallback = await discoverBundledRpiSkills(bundledRpiRoot)
		const diagnostics = [catalogDiagnostic, ...fallback.diagnostics]
		const summary = {
			...fallback.summary,
			checked: fallback.summary.checked + 1,
			errors: fallback.summary.errors + 1,
			diagnosticCount: diagnostics.length,
		}
		skillTool = createSkillTool({ skills: fallback.skills })
		logger.info(
			{
				discovery: 'codex-skills',
				stage: 'summary',
				outcome: 'complete',
				mode: 'bundled-fallback',
				sources: fallback.sources,
				diagnostics,
				summary,
			},
			'Codex skill discovery complete',
		)
	}

	const openlayerTools = createOpenlayerTools({
		orpc: services.orpc,
		runDiffCommentEffect: (effect) => services.daemonRuntime.runPromise(effect),
		taskId: session.task_id,
		enableLibraryResearcher: effectiveSettings.experimentalSubagentsEnabled,
	})
	const openlayerToolNames = Object.keys(openlayerTools)
	if (openlayerToolNames.length > 0) {
		logger.info({ sessionId: session.id, tools: openlayerToolNames }, 'Loaded openlayer tools for CodeLayer agent')
	}

	const controller = new AbortController()

	const interruptAdapter = {
		interrupt: async () => {
			controller.abort()
		},
	}

	const commitAttrEnv = await commitAttributionEnv(session.id, { cwd, codingAgent: 'codelayer' })

	const hasArtifactSyncHooks = !!artifactSync
	const postToolUseHooks = [
		createCodelayerCommitAttributionHook({ sessionId: session.id, cwd }),
		createCodelayerWorkflowRoutingHook(workflowType, worktreeTiming, sessionIsInWorktree),
	]

	if (artifactSync) {
		postToolUseHooks.push(
			createCodelayerArtifactSyncHook(
				artifactSync.manager,
				session.id,
				cwd,
				artifactSync.taskId,
				taskSlug,
				ticketId,
				ticketProvider,
				services,
			),
			createCodelayerArtifactReadSyncHook(artifactSync.manager, session.id, cwd, artifactSync.taskId, taskSlug),
		)
	}

	if (session.task_id) {
		postToolUseHooks.push(
			createCodelayerTaskDiffCaptureHook({ taskId: session.task_id, sessionId: session.id, services }),
		)
	}
	logger.info(
		{ sessionId: session.id, hasArtifactSyncHooks, hasSyncManager: !!artifactSync, taskId: session.task_id },
		'CodeLayer agent creating with hooks configuration',
	)

	let providerOptionOverrides
	if (provider === 'codex') {
		const supportsConfiguredEffort = isCodexReasoningEffort(sessionEffort)
		const hasFastMode = session.fast_mode != null
		if (supportsConfiguredEffort && hasFastMode) {
			providerOptionOverrides = {
				codex: {
					reasoningSummary: 'detailed' as const,
					promptCacheKey: session.id,
					reasoningEffort: sessionEffort,
					fastMode: session.fast_mode,
				},
			}
		} else if (supportsConfiguredEffort) {
			providerOptionOverrides = {
				codex: {
					reasoningSummary: 'detailed' as const,
					promptCacheKey: session.id,
					reasoningEffort: sessionEffort,
				},
			}
		} else if (hasFastMode) {
			providerOptionOverrides = {
				codex: {
					reasoningSummary: 'detailed' as const,
					promptCacheKey: session.id,
					fastMode: session.fast_mode,
				},
			}
		} else {
			providerOptionOverrides = {
				codex: { reasoningSummary: 'detailed' as const, promptCacheKey: session.id },
			}
		}
	} else if (provider === 'anthropic' && isAnthropicEffort(sessionEffort)) {
		providerOptionOverrides = { anthropic: { effort: sessionEffort } }
	}

	let agentOptions: Parameters<typeof createCodelayerAgent>[0] = {
		model,
		cwd,
		providerOptionOverrides,
		systemPromptAdditions,
		skillTool,
		additionalTools: openlayerTools,
		// Set even when empty: the bash tool then builds its env from process.env, which no longer holds
		// credentials. Without it, Bun hands the tool's shells the daemon's startup environment.
		shellEnv: commitAttrEnv,
		hooks: {
			approval: [createCodelayerApprovalHook(services, session, cwd)],
			postToolUse: postToolUseHooks,
		},
	}
	if (researchSubagentModel) agentOptions = { ...agentOptions, researchModel: researchSubagentModel }
	const agent = await createCodelayerAgent(agentOptions)

	logger.info(
		{
			sessionId: session.id,
			provider,
			model: modelId,
			researchSubagentModel: researchSubagentModelId ?? null,
			effort: sessionEffort ?? null,
			fastMode: session.fast_mode ?? null,
		},
		'session.start.codelayer',
	)

	logger.debug({ sessionId: session.id, hasArtifactSyncHooks }, 'CodeLayer agent created successfully')

	await services.orpc.sessions.update({
		sessionId: session.id,
		status: 'running',
	})

	let initialState: AgentState
	if (forkMeta) {
		if (forkMeta.agent !== 'codelayer') {
			throw new Error('CodeLayer execution received non-CodeLayer fork metadata')
		}
		const snapshotState = parsePersistedAgentState(
			await services.orpc.codelayerState.snapshot.get({
				sessionId: session.id,
				runIndex: forkMeta.sourceSnapshotRunIndex,
			}),
		)
		if (!snapshotState) {
			throw new Error('CodeLayer fork snapshot is missing or expired')
		}
		initialState = {
			...snapshotState,
			messages: [...snapshotState.messages, userMessage(session.prompt ?? '')],
		}
		logger.info(
			{
				sessionId: session.id,
				sourceSessionId: forkMeta.sourceSessionId,
				forkAtEventId: forkMeta.forkAtEventId,
				forkAtRunIndex: forkMeta.forkAtRunIndex,
				sourceSnapshotRunIndex: forkMeta.sourceSnapshotRunIndex,
				messageCount: initialState.messages.length,
				messageRoles: initialState.messages.map((m) => m.role),
			},
			'CodeLayer agent loading state for fork',
		)
	} else if (resumeSessionId) {
		const savedState = parsePersistedAgentState(
			await services.orpc.codelayerState.get({
				sessionId: session.id,
			}),
		)
		if (savedState) {
			initialState = {
				...savedState,
				messages: [...savedState.messages, userMessage(session.prompt ?? '')],
			}
		} else {
			initialState = startState([userMessage(session.prompt ?? '')])
		}
		logger.info(
			{
				sessionId: session.id,
				resumed: savedState !== null,
				messageCount: initialState.messages.length,
				messageRoles: initialState.messages.map((m) => m.role),
				hasPendingToolCalls: !!(initialState.pendingToolCalls && initialState.pendingToolCalls.length > 0),
				pendingToolCallCount: initialState.pendingToolCalls?.length ?? 0,
			},
			'CodeLayer agent loading state for resume',
		)
	} else {
		initialState = startState([userMessage(session.prompt ?? '')])
	}

	logger.info({ sessionId: session.id, cwd, hasSync: !!artifactSync }, 'CodeLayer agent starting')

	let unsubscribeInterrupt: (() => void) | undefined

	try {
		unsubscribeInterrupt = subscribeToSessionInterrupt({
			sessionId: session.id,
			interruptState,
			eventIterator: interruptAdapter,
			closeInputStream: undefined,
			sessionsCollection: services.collections.sessions,
		})

		const run = agent.run({ state: initialState, signal: controller.signal, stream: true })
		await processCodelayerEvents(run, session, services.orpc, services.daemonRuntime, interruptState)

		const result = await run.result

		logger.debug(
			{
				sessionId: session.id,
				finishReason: result.finishReason,
				hasError: !!result.error,
				errorType: result.error?.type,
				errorMessage: result.error?.message,
				stateMessageCount: result.state.messages.length,
				stateMessageRoles: result.state.messages.map((m) => m.role),
			},
			'CodeLayer agent run completed',
		)

		// Initiated before the error/status branches so success, failure, and interrupt all capture the
		// tokens, but fire-and-forget so a slow or failing analytics write neither delays nor fails the
		// session. A re-executed codelayer run mints a new key, so idempotency holds within a run, not
		// across re-executions.
		//
		// AgentLayer reports cache-INCLUSIVE prompt totals, while the stored contract is Anthropic-style
		// (input_tokens EXCLUDES cache); toUsageEventTokenMap converts.
		const usageReportKey = randomUUID()
		const runUsageEntries = Object.entries(result.tokenUsage.byModel).map(([model, u]) => {
			const tokens = toUsageEventTokenMap(u)
			if (RAW_TOTAL_KEY in tokens) {
				logger.warn(
					{ sessionId: session.id, model, stored: tokens },
					'Token counters reconciled during conversion; raw values kept alongside in the tokens map',
				)
			}
			if (u.estimatedCostUsd === undefined) return { model, tokens }
			return { model, tokens, costUsd: u.estimatedCostUsd }
		})
		if (runUsageEntries.length > 0) {
			void services.orpc.sessions.usage
				.record({
					sessionId: session.id,
					reportKey: usageReportKey,
					source: 'codelayer_run',
					occurredAt: Date.now(),
					entries: runUsageEntries,
				})
				.catch((err) => {
					logger.error({ sessionId: session.id, err }, 'Failed to record codelayer usage (non-fatal)')
				})
		}

		// Terminal child continuation state must survive every daemon boundary, including
		// root errors and interruptions. Persist before any status-specific early return.
		const sanitizedState = sanitizeStateForPersistence(result.state)
		await services.orpc.codelayerState.upsert({
			sessionId: session.id,
			state: encodeAgentState(sanitizedState),
		})
		logger.info({ sessionId: session.id }, 'CodeLayer agent state saved')

		if (result.finishReason === 'error' && result.error) {
			logger.error(
				{ sessionId: session.id, errorType: result.error.type, errorMessage: result.error.message },
				'CodeLayer agent run finished with error',
			)
			await services.orpc.sessions.update({
				sessionId: session.id,
				status: 'failed',
				errorMessage: result.error.message,
			})
			return
		}

		if (result.error) {
			logger.warn(
				{
					sessionId: session.id,
					finishReason: result.finishReason,
					errorType: result.error.type,
					errorMessage: result.error.message,
				},
				'CodeLayer agent run has error but finishReason is not error',
			)
			await services.orpc.sessions.update({
				sessionId: session.id,
				status: 'failed',
				errorMessage: result.error.message,
			})
			return
		}

		// Per-run totals: the API accumulates them into the session totals, deduped by usageReportKey.
		const tokenUsage = result.tokenUsage
		const totalCostUsd = tokenUsage.totals.estimatedCostUsd

		// This snapshot lands in sessions.model_usage, which readers compare against
		// session_usage_events, so the two must agree on what input_tokens means.
		const modelUsage =
			Object.keys(tokenUsage.byModel).length > 0
				? Object.fromEntries(
						Object.entries(tokenUsage.byModel).map(([modelKey, usage]) => [
							modelKey,
							toConventionalTokenMap(usage),
						]),
					)
				: undefined

		if (!(await Effect.runPromise(interruptState.wasInterrupted))) {
			if (totalCostUsd !== undefined && modelUsage !== undefined) {
				await services.orpc.sessions.update({
					sessionId: session.id,
					status: 'ready_for_input',
					totalCostUsd,
					modelUsage,
					usageReportKey,
				})
			} else if (totalCostUsd !== undefined) {
				await services.orpc.sessions.update({
					sessionId: session.id,
					status: 'ready_for_input',
					totalCostUsd,
					usageReportKey,
				})
			} else if (modelUsage !== undefined) {
				await services.orpc.sessions.update({
					sessionId: session.id,
					status: 'ready_for_input',
					modelUsage,
					usageReportKey,
				})
			} else {
				await services.orpc.sessions.update({ sessionId: session.id, status: 'ready_for_input' })
			}
			logger.info({ sessionId: session.id }, 'CodeLayer agent ready for input')
		} else {
			if (totalCostUsd !== undefined && modelUsage !== undefined) {
				await services.orpc.sessions.update({
					sessionId: session.id,
					totalCostUsd,
					modelUsage,
					usageReportKey,
				})
			} else if (totalCostUsd !== undefined) {
				await services.orpc.sessions.update({ sessionId: session.id, totalCostUsd, usageReportKey })
			} else if (modelUsage !== undefined) {
				await services.orpc.sessions.update({ sessionId: session.id, modelUsage, usageReportKey })
			}
		}
	} catch (error: unknown) {
		const err = error as Error

		if (await Effect.runPromise(interruptState.wasInterrupted)) {
			logger.info({ sessionId: session.id }, 'CodeLayer session interrupted by user request')
		} else {
			logger.error({ sessionId: session.id, err }, 'CodeLayer agent error')
			await services.orpc.sessions.update({
				sessionId: session.id,
				status: 'failed',
				errorMessage: err.message ?? 'Unknown error',
			})
			throw error
		}
	} finally {
		unsubscribeInterrupt?.()
	}

	await handleInterruptOutcome({
		interruptState,
		sessionId: session.id,
		orpc: services.orpc,
		shutdown: services.shutdown,
		onResume: async (prompt) => {
			await services.orpc.sessions.events.create({
				sessionId: session.id,
				eventType: 'message',
				role: 'user',
				codingAgentSessionId: session.id,
				content: prompt,
			})

			await runSession({
				session: { ...session, prompt },
				resumeSessionId: session.id,
				services,
				execute: executeCodelayer,
			})
		},
	})
}
