import { extractNextStepEffect } from '@openlayer/ai/extract-next-step/effect'
import { lockSessionDaemonRuns } from '@openlayer/db/authz'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sessions } from '@openlayer/db/tables/sessions'
import { tasks } from '@openlayer/db/tables/tasks'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { resolveEffectiveContextWindow } from '@openlayer/schemas/effect/model-context'
import { isStructuredTaskWorkflow } from '@openlayer/schemas/effect/taskconfiguration'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'

import { getTxId } from '../../../db/get-tx-id'
import { queuedMessageAlreadySentAsEvent } from '../../../db/queued-message-already-sent'
import { rejectPendingApprovals } from '../../../db/reject-pending-approvals'
import { anthropicKeyConfigured } from '../../../lib/language-model'
import { buildAttributedPrompt } from '../../../lib/session-prompt-attribution'
import { logger } from '../../../logger'
import { daemonBase } from '../../base'
import { checkAutoAdvance } from './check-auto-advance'
import { mergeModelUsage } from './merge-model-usage'

type ConversationEventInputWithId = Pick<
	typeof conversationEvents.$inferSelect,
	'id' | 'role' | 'content' | 'event_type'
>

/**
 * How many applied usage-report keys to remember per session. A replayed report is only
 * double-counted if its key has already been evicted, so the bound just needs to exceed the
 * number of runs that can complete while a retry of an earlier report is still pending
 * (the daemon's oRPC client makes 5 attempts spaced 2s apart).
 */
const APPLIED_USAGE_REPORT_KEYS_LIMIT = 20

export const updateSessionProcedure = daemonBase.sessions.update.handler(async ({ input, context, errors }) => {
	const { userId, hostId } = context.auth
	const { services } = context
	const { db } = services

	try {
		const txResult = await db.transaction(async (tx) => {
			const session = await lockSessionDaemonRuns(tx, input.sessionId, { userId, hostId }, Date.now(), [
				'task_id',
				'resource_owner_user_id',
				'provider',
				'coding_agent',
				'total_cost_usd',
				'model_usage',
				'applied_usage_report_keys',
				'status',
			])

			if (!session) {
				throw errors.NOT_FOUND()
			}

			const updateFields: Record<string, unknown> = {}
			if (input.codingAgentSessionId !== undefined) {
				updateFields.coding_agent_session_id = input.codingAgentSessionId
			}
			if (input.status !== undefined) {
				updateFields.status = input.status
				if (input.status === 'launching' || input.status === 'running') {
					updateFields.last_activity_at = BigInt(Date.now())
				}
			}
			if (input.model !== undefined) {
				updateFields.model = input.model
			}
			if (input.resolvedModel !== undefined) {
				updateFields.resolved_model = input.resolvedModel
			}
			if (input.errorMessage !== undefined) {
				updateFields.error_message = input.errorMessage
			}
			if (input.errorReason !== undefined) {
				updateFields.error_reason = input.errorReason
			}
			if (input.contextWindowTokens !== undefined) {
				updateFields.context_window_tokens = input.contextWindowTokens
			}
			if (input.contextWindowLimit !== undefined) {
				updateFields.context_window_limit = input.contextWindowLimit
			}
			if (input.isCompacting !== undefined) {
				updateFields.is_compacting = input.isCompacting
			}
			// Usage reports are per-run totals (the SDK's cumulative counters reset when a session
			// is resumed with a fresh query), so accumulate them into the session totals instead of
			// overwriting. usageReportKey dedupes retry replays: the daemon's oRPC client retries
			// failed calls with an identical payload, and re-applying the same report would
			// double-count. A bounded list of recent keys (not just the last one) is kept because a
			// delayed retry can arrive after a newer run's report was applied.
			const appliedKeys = session.applied_usage_report_keys ?? []
			const reportsUsage = input.totalCostUsd !== undefined || input.modelUsage !== undefined
			if (reportsUsage && input.usageReportKey !== undefined && !appliedKeys.includes(input.usageReportKey)) {
				if (input.totalCostUsd !== undefined) {
					updateFields.total_cost_usd = (session.total_cost_usd ?? 0) + input.totalCostUsd
				}
				if (input.modelUsage !== undefined) {
					updateFields.model_usage = mergeModelUsage(session.model_usage ?? {}, input.modelUsage)
				}
				updateFields.applied_usage_report_keys = [...appliedKeys, input.usageReportKey].slice(
					-APPLIED_USAGE_REPORT_KEYS_LIMIT,
				)
			}

			const modelForLimit = input.model ?? input.resolvedModel
			if (input.contextWindowLimit === undefined && modelForLimit !== undefined) {
				updateFields.context_window_limit = resolveEffectiveContextWindow({
					provider: session.provider,
					model: modelForLimit,
					codingAgent: session.coding_agent,
				})
			}

			// Only updateFields.status is overridden, not input.status, so side effects keyed on the
			// reported status (extraction, approval denial) still fire.
			const drainMode =
				input.status === 'ready_for_input'
					? ('completion' as const)
					: input.status === 'interrupted'
						? ('interrupt' as const)
						: null

			if (drainMode) {
				let batchDelivery = true
				if (drainMode === 'completion') {
					const [userSettingsRow] = await tx
						.select({ prefer_batch_queue_delivery: userSettings.prefer_batch_queue_delivery })
						.from(userSettings)
						.where(eq(userSettings.user_id, session.resource_owner_user_id))
						.limit(1)

					batchDelivery = userSettingsRow?.prefer_batch_queue_delivery ?? true
				}
				const pendingConditions = [
					eq(queuedMessages.resource_owner_user_id, session.resource_owner_user_id),
					eq(queuedMessages.session_id, input.sessionId),
					eq(queuedMessages.status, 'pending'),
				]
				if (drainMode === 'interrupt') {
					pendingConditions.push(eq(queuedMessages.deliver_on_interrupt, true))
				}

				await tx
					.update(queuedMessages)
					.set({ status: 'delivered', updated_at: BigInt(Date.now()) })
					.where(and(...pendingConditions, queuedMessageAlreadySentAsEvent))

				let pendingQuery = tx
					.select({
						id: queuedMessages.id,
						content: queuedMessages.content,
						user_id: queuedMessages.user_id,
						author_display_name: queuedMessages.author_display_name,
						multiplayer_prompting_active: queuedMessages.multiplayer_prompting_active,
						created_at: queuedMessages.created_at,
					})
					.from(queuedMessages)
					.where(and(...pendingConditions))
					.orderBy(asc(queuedMessages.created_at))
					.$dynamic()

				if (drainMode === 'completion' && !batchDelivery) {
					pendingQuery = pendingQuery.limit(1)
				}

				const pendingQueuedMessages = await pendingQuery

				if (pendingQueuedMessages.length === 0) {
					logger.info(
						{ sessionId: input.sessionId, drainMode },
						drainMode === 'completion'
							? 'Auto-continue skipped — no pending messages'
							: 'Interrupt drain skipped — no flagged messages',
					)
				} else {
					const concatenatedPrompt = buildAttributedPrompt(
						pendingQueuedMessages.map((m) => ({
							content: m.content,
							authorDisplayName: m.author_display_name,
							multiplayerPromptingActive: m.multiplayer_prompting_active,
						})),
					)

					updateFields.status = 'resuming'
					updateFields.prompt = concatenatedPrompt
					updateFields.num_events = sql`${sessions.num_events} + ${pendingQueuedMessages.length}`

					await tx
						.update(queuedMessages)
						.set({ status: 'delivered', updated_at: BigInt(Date.now()) })
						.where(
							inArray(
								queuedMessages.id,
								pendingQueuedMessages.map((m) => m.id),
							),
						)

					for (const msg of pendingQueuedMessages) {
						await tx.insert(conversationEvents).values({
							id: msg.id,
							session_id: input.sessionId,
							resource_owner_user_id: session.resource_owner_user_id,
							task_id: session.task_id,
							event_type: 'message',
							role: 'user',
							content: msg.content,
							user_id: msg.user_id,
						})
					}

					logger.info(
						{
							sessionId: input.sessionId,
							messageCount: pendingQueuedMessages.length,
							drainMode,
							batchDelivery,
						},
						drainMode === 'completion'
							? 'Auto-continuing session with queued messages'
							: 'Delivering interrupt-and-send messages',
					)
				}
			}

			// A retry replay of a usage-only report leaves nothing to write, and drizzle throws on an
			// empty set().
			if (Object.keys(updateFields).length > 0) {
				await tx.update(sessions).set(updateFields).where(eq(sessions.id, input.sessionId))
			}

			if (input.status === 'interrupted') {
				await rejectPendingApprovals(tx, {
					sessionId: input.sessionId,
					hostId: context.auth.hostId,
					comment: 'Session interrupted by user',
				})
			}

			let conversationEventsResult: ConversationEventInputWithId[] = []

			if (input.status === 'ready_for_input') {
				const rawEvents = await tx
					.select({
						id: conversationEvents.id,
						role: conversationEvents.role,
						content: conversationEvents.content,
						event_type: conversationEvents.event_type,
					})
					.from(conversationEvents)
					.where(
						and(
							eq(conversationEvents.session_id, input.sessionId),
							isNull(conversationEvents.parent_tool_use_id),
							eq(conversationEvents.event_type, 'message'),
						),
					)
					.orderBy(asc(conversationEvents.created_at))
				conversationEventsResult = rawEvents
			}

			let firstTaskCompletedAt: bigint | null = null
			const reachedReadyForInput =
				input.status === 'ready_for_input' &&
				updateFields.status === 'ready_for_input' &&
				(session.status === 'launching' || session.status === 'running')
			if (reachedReadyForInput) {
				const completedAt = BigInt(Date.now())
				const [task] = session.task_id
					? await tx
							.select({ workflow_type: tasks.workflow_type })
							.from(tasks)
							.where(eq(tasks.id, session.task_id))
							.limit(1)
					: []
				const [milestone] = await tx
					.insert(userSettings)
					.values({
						user_id: userId,
						first_task_completed_at: completedAt,
					})
					.onConflictDoUpdate({
						target: [userSettings.user_id],
						set: {
							first_task_completed_at: completedAt,
							updated_at: completedAt,
						},
						where: isNull(userSettings.first_task_completed_at),
					})
					.returning({ first_task_completed_at: userSettings.first_task_completed_at })
				firstTaskCompletedAt = milestone?.first_task_completed_at ?? null

				if (task && isStructuredTaskWorkflow(task.workflow_type)) {
					await tx
						.insert(userSettings)
						.values({
							user_id: userId,
							first_structured_workflow_completed_at: completedAt,
						})
						.onConflictDoUpdate({
							target: [userSettings.user_id],
							set: { first_structured_workflow_completed_at: completedAt, updated_at: completedAt },
							where: isNull(userSettings.first_structured_workflow_completed_at),
						})
				}
			}

			const txid = await getTxId(tx)
			return {
				success: true,
				txid,
				conversationEventsResult,
				session,
				firstTaskCompletedAt,
			}
		})

		if (input.status === 'ready_for_input' && txResult.conversationEventsResult.length > 0) {
			// Extraction must complete first so auto-advance can read next_step_suggestions.
			void runExtractionThenAutoAdvanceAsync(
				db,
				input.sessionId,
				context.auth.userId,
				txResult.conversationEventsResult,
			)
		}

		return {
			success: txResult.success,
			transactionId: txResult.txid,
		}
	} catch (error: unknown) {
		logger.error(error, 'Failed to update session')
		throw error
	}
})

async function runExtractionAsync(
	db: PostgresJsDatabase,
	sessionId: string,
	userId: string,
	messageContent: string,
	eventId: string,
) {
	try {
		const extraction = await Effect.runPromise(
			extractNextStepEffect(messageContent).pipe(
				Effect.catch((error) =>
					Effect.succeed({
						parsedAt: Date.now(),
						extraction: { type: 'no_next_step' as const, reason: 'Extraction failed' },
						extractionError: error.message,
					}),
				),
			),
		)
		if (extraction.extractionError) {
			logger.error({ sessionId, error: extraction.extractionError }, 'Next step extraction failed')
		}
		// Only update if we found a next step - don't overwrite previous good extraction with no_next_step
		if (extraction.extraction.type === 'next_step_found') {
			await db
				.update(sessions)
				.set({ next_step_suggestions: [extraction] })
				.where(and(eq(sessions.id, sessionId), eq(sessions.created_by, userId)))

			await db
				.update(conversationEvents)
				.set({ next_step_suggestion: extraction })
				.where(and(eq(conversationEvents.id, eventId), eq(conversationEvents.resource_owner_user_id, userId)))
		}
	} catch (err) {
		logger.error({ err, sessionId }, 'Next step extraction failed')
	}
}

async function runExtractionThenAutoAdvanceAsync(
	db: PostgresJsDatabase,
	sessionId: string,
	userId: string,
	conversationEvents: ConversationEventInputWithId[],
) {
	const lastAssistantMessage = conversationEvents
		.filter((e) => e.event_type === 'message' && e.role === 'assistant')
		.at(-1)

	if (lastAssistantMessage?.content && lastAssistantMessage.id && anthropicKeyConfigured()) {
		await runExtractionAsync(db, sessionId, userId, lastAssistantMessage.content, lastAssistantMessage.id)
	}

	await checkAutoAdvance(db, sessionId)
}
