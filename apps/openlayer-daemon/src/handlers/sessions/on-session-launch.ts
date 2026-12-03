import type { Session } from '@openlayer/db/tables/sessions'
import {
	CodelayerForkMetadataSchema,
	FoldForkMetadataSchema,
	LegacyClaudeForkMetadataSchema,
} from '@openlayer/openlayer-api-contract/api/sessions/fork'
import { type LaunchableCodingAgent, LaunchableCodingAgentZodSchema } from '@openlayer/schemas/coding-agent'
import type { WorkspaceSetupState, WorkspaceSpec } from '@openlayer/schemas/effect/workspace'
import { Match } from 'effect'
import z from 'zod/v4'

import type { DaemonServices } from '@/agents/claudecode/types'
import {
	type NormalizedForkMeta,
	parseSessionForExecution,
	runSession,
	type SessionExecutor,
} from '@/agents/shared/run-session'
import type { SessionChangeMessage } from '@/collections/types'
import { workspaceSetupStateAllowsSessionLaunch } from '@/lib/workspace/ledger'
import { logger } from '@/logger'

const executorForLaunchableAgent = (
	agent: LaunchableCodingAgent,
	executors: DaemonServices['executors'],
): SessionExecutor =>
	Match.value(agent).pipe(
		Match.when('claude', () => executors.claude),
		Match.when('codelayer', () => executors.codelayer),
		Match.when('fold', () => executors.fold),
		Match.exhaustive,
	)

function normalizeForkMeta(raw: unknown): NormalizedForkMeta | null {
	const fold = FoldForkMetadataSchema.safeParse(raw)
	if (fold.success) return fold.data
	const codelayer = CodelayerForkMetadataSchema.safeParse(raw)
	if (codelayer.success) {
		return {
			agent: 'codelayer',
			sourceSessionId: codelayer.data.sourceSessionId,
			forkAtEventId: codelayer.data.forkAtEventId,
			forkAtRunIndex: codelayer.data.forkAtRunIndex,
			sourceSnapshotRunIndex: codelayer.data.sourceSnapshotRunIndex,
		}
	}
	const claude = LegacyClaudeForkMetadataSchema.safeParse(raw)
	return claude.success ? { agent: 'claude', ...claude.data } : null
}

interface SessionLaunchChange {
	readonly type: 'insert' | 'update' | 'delete'
	readonly value: Session | SessionChangeMessage['value']
}

export function shouldLaunchSession(change: SessionLaunchChange): boolean {
	const session = change.value
	return (
		(change.type === 'update' || change.type === 'insert') &&
		(session.status === 'ready_for_launch' || session.status === 'waiting_for_workspace')
	)
}

export interface WorkspaceLaunchGate {
	workspaceSetupState: WorkspaceSetupState
	workspaceSpec: WorkspaceSpec | null
}

export async function handleLaunchSession(
	change: SessionLaunchChange,
	services: DaemonServices,
	workspaceLaunchGate?: WorkspaceLaunchGate,
) {
	const session = change.value
	if (!shouldLaunchSession(change)) return
	if (session.task_id !== null) {
		const task = services.collections.tasks.toArray.find((candidate) => candidate.id === session.task_id)
		if (task === undefined) return
		if (workspaceLaunchGate === undefined && task.workspace_spec != null) return
	}

	if (
		workspaceLaunchGate !== undefined &&
		!workspaceSetupStateAllowsSessionLaunch(
			workspaceLaunchGate.workspaceSetupState,
			workspaceLaunchGate.workspaceSpec,
		)
	) {
		logger.debug(
			{ sessionId: session.id, taskId: session.task_id, sessionStatus: session.status },
			'Session launch skipped because workspace launch gate is blocked',
		)
		return
	}

	const launchableAgent = LaunchableCodingAgentZodSchema.safeParse(session.coding_agent)
	if (!launchableAgent.success) {
		logger.error(
			`Coding agent ${session.coding_agent} is not supported for launching sessions yet (session ${session.id})`,
		)
		await services.orpc.sessions.update({
			sessionId: session.id,
			status: 'failed',
			errorMessage: `The ${session.coding_agent} coding agent is not currently supported.`,
		})
		return
	}

	await services.orpc.sessions.update({
		sessionId: session.id,
		status: 'launching',
	})
	logger.info(`Marked session ${session.id} as launching`)

	const typedSession = parseSessionForExecution(session)
	if (!typedSession) {
		logger.error({ sessionId: session.id }, 'Received an invalid session from the sync collection')
		await services.orpc.sessions.update({
			sessionId: session.id,
			status: 'failed',
			errorMessage: 'Session data could not be validated before launch.',
		})
		return
	}
	const execute = executorForLaunchableAgent(launchableAgent.data, services.executors)

	if (session.forked_from_session_id) {
		const forkData = z.object({ fork: z.unknown() }).safeParse(session.fork_data)
		const rawForkMeta = forkData.success ? forkData.data.fork : null
		if (!rawForkMeta) {
			logger.error({ sessionId: session.id }, 'Forked session missing fork metadata in fork_data')
			await services.orpc.sessions.update({
				sessionId: session.id,
				status: 'failed',
				errorMessage: 'Forked session missing fork metadata',
			})
			return
		}

		const forkMeta = normalizeForkMeta(rawForkMeta)
		if (!forkMeta) {
			logger.error({ sessionId: session.id, forkMeta: rawForkMeta }, 'Forked session has invalid fork metadata')
			await services.orpc.sessions.update({
				sessionId: session.id,
				status: 'failed',
				errorMessage: 'Forked session has invalid fork metadata',
			})
			return
		}

		await runSession({
			session: typedSession,
			forkMeta,
			services,
			execute,
		})
	} else {
		await runSession({ session: typedSession, services, execute })
	}
}
