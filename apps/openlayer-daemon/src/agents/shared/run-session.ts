import { sessionSelectSchema, type SessionRow } from '@openlayer/db/tables/sessions'
import { FoldForkMetadataSchema } from '@openlayer/openlayer-api-contract/api/sessions/fork'
import type { CodingAgent } from '@openlayer/schemas/coding-agent'
import { Cause, Effect } from 'effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import type z from 'zod/v4'

import { describeUnknownError } from '@/lib/safe-error-display'
import { logger } from '@/logger'

import type { DaemonServices } from '../claudecode/types'
import { createInterruptState, type InterruptStateService } from './interrupt-state.service'

export type SessionForExecution = Omit<SessionRow, 'fork_data'> & { fork_data: unknown }

/** Electric collection values include TanStack virtual fields and arrive from a network boundary. */
export function parseSessionForExecution(value: unknown): SessionForExecution | null {
	const result = sessionSelectSchema.safeParse(value)
	return result.success ? result.data : null
}

const CauseCarrier = Schema.Struct({ cause: Schema.Unknown })

function extractErrorMessage(error: unknown): string {
	const cause = Option.getOrUndefined(Schema.decodeUnknownOption(CauseCarrier)(error))?.cause
	if (Cause.isCause(cause)) {
		const failure = cause.reasons.find(Cause.isFailReason)?.error
		if (failure !== undefined) return describeUnknownError(failure)
	}
	return describeUnknownError(error)
}

/**
 * Why a session run started. `lost-resume` means the synchronized row moved from `lost` to
 * `resuming`, so a provider may replace process-local work the database already declared stale.
 * Every other run, including launches, is `ordinary`.
 */
export type SessionContinuationKind = 'ordinary' | 'lost-resume'

export interface SessionContext {
	session: SessionForExecution
	services: DaemonServices
	interruptState: InterruptStateService
	continuationKind?: SessionContinuationKind
}

export type SessionExecutor = (ctx: SessionContext, resumeSessionId?: string, forkMeta?: ForkMeta) => Promise<void>

export interface RunSessionOptions {
	session: SessionForExecution
	services: DaemonServices
	resumeSessionId?: string
	forkMeta?: NormalizedForkMeta
	continuationKind?: SessionContinuationKind
	execute: SessionExecutor
}

type ClaudeForkMeta = {
	agent: Extract<CodingAgent, 'claude'>
	forkFromCodingAgentSessionId: string
	forkAtCodingAgentEventId: string
}

type CodelayerForkMeta = {
	agent: Extract<CodingAgent, 'codelayer'>
	sourceSessionId: string
	forkAtEventId: string
	forkAtRunIndex: number
	sourceSnapshotRunIndex: number
}

type FoldForkMeta = z.infer<typeof FoldForkMetadataSchema>

export type NormalizedForkMeta = ClaudeForkMeta | CodelayerForkMeta | FoldForkMeta
export type ForkMeta = NormalizedForkMeta

/** Runs after shutdown coordination, so it must never throw or gate shutdown. */
async function collectAndRecordPostRun(args: {
	session: SessionForExecution
	services: DaemonServices
}): Promise<void> {
	const { session, services } = args

	// The agent may have created its own branch during the run; the server links pull requests
	// through this session→repository record.
	await services.repositoryObserver?.observeSession(session.id)
}

export async function runSession(opts: RunSessionOptions): Promise<void> {
	const { session, services, resumeSessionId, forkMeta, execute, continuationKind = 'ordinary' } = opts
	const sessionId = session.id

	try {
		await services.shutdown.withSessionCompletion(sessionId, async () => {
			const interruptState = await createInterruptState()

			void services.repositoryObserver?.observeSession(sessionId)

			try {
				await execute({ session, services, interruptState, continuationKind }, resumeSessionId, forkMeta)
				logger.info(`Session ${sessionId} completed`)
			} catch (error) {
				const wasInterrupted = await Effect.runPromise(interruptState.wasInterrupted)
				if (!wasInterrupted) {
					logger.error({ sessionId, error }, 'Session failed')
					const errorMessage = extractErrorMessage(error)
					await services.orpc.sessions.update({
						sessionId,
						status: 'failed',
						errorMessage,
					})
				}
				throw error
			}
		})
	} finally {
		void collectAndRecordPostRun({ session, services }).catch((error) => {
			logger.error({ sessionId, error }, 'Post-run hook failed unexpectedly')
		})
	}
}
