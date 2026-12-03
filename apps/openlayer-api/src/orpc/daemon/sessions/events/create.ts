import { lockSessionDaemonRuns } from '@openlayer/db/authz'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { type SessionLabel, type SessionStatus, sessions } from '@openlayer/db/tables/sessions'
import { tasks } from '@openlayer/db/tables/tasks'
import { eq, sql } from 'drizzle-orm'
import type { PgDatabase, PgUpdateSetSource } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import { Option, Schema } from 'effect'

import { getTxId } from '../../../../db/get-tx-id'
import { decodeLegacyJsonb } from '../../../../lib/legacy-jsonb'
import { stripNullBytes } from '../../../../lib/strip-null-bytes'
import { logger } from '../../../../logger'
import { daemonBase, type Services } from '../../../base'

const RPI_SKILL_NAMES = [
	'create-research-questions',
	'iterate-research-questions',
	'create-research',
	'iterate-research',
	'create-prd',
	'iterate-prd',
	'create-tdd',
	'iterate-tdd',
	'create-design-discussion',
	'iterate-design-discussion',
	'create-structure-outline',
	'iterate-structure-outline',
	'create-plan',
	'iterate-plan',
	'setup-worktree',
	'implement-plan',
	'implement-outline',
	'iterate-implementation',
	'describe-pr',
] as const
const RpiSkillName = Schema.Literals(RPI_SKILL_NAMES)
type RpiSkillName = (typeof RPI_SKILL_NAMES)[number]

const SkillToolInput = Schema.Struct({
	skill: Schema.optional(Schema.String),
	name: Schema.optional(Schema.String),
})

const skillToLabel: Record<RpiSkillName, SessionLabel> = {
	'create-research-questions': { name: 'rpi:research-questions', title: 'research-questions' },
	'iterate-research-questions': { name: 'rpi:research-questions', title: 'research-questions' },
	'create-research': { name: 'rpi:research', title: 'research' },
	'iterate-research': { name: 'rpi:research', title: 'research' },
	'create-prd': { name: 'rpi:design-prd', title: 'design-prd' },
	'iterate-prd': { name: 'rpi:design-prd', title: 'design-prd' },
	'create-tdd': { name: 'rpi:design-tdd', title: 'design-tdd' },
	'iterate-tdd': { name: 'rpi:design-tdd', title: 'design-tdd' },
	'create-design-discussion': { name: 'rpi:design', title: 'design' },
	'iterate-design-discussion': { name: 'rpi:design', title: 'design' },
	'create-structure-outline': { name: 'rpi:structure', title: 'structure' },
	'iterate-structure-outline': { name: 'rpi:structure', title: 'structure' },
	'create-plan': { name: 'rpi:plan', title: 'plan' },
	'iterate-plan': { name: 'rpi:plan', title: 'plan' },
	'setup-worktree': { name: 'rpi:worktree-setup', title: 'worktree-setup' },
	'implement-plan': { name: 'rpi:implementation', title: 'implementation' },
	'implement-outline': { name: 'rpi:implementation', title: 'implementation' },
	'iterate-implementation': { name: 'rpi:implementation', title: 'implementation' },
	'describe-pr': { name: 'rpi:describe-pr', title: 'describe-pr' },
}

const SKILL_TO_STATUS: Record<RpiSkillName, string | undefined> = {
	'create-research-questions': 'questions-in-progress',
	'iterate-research-questions': 'questions-in-progress',
	'create-research': 'research-in-progress',
	'iterate-research': 'research-in-progress',
	'create-prd': undefined,
	'iterate-prd': undefined,
	'create-tdd': undefined,
	'iterate-tdd': undefined,
	'create-design-discussion': 'design-in-progress',
	'iterate-design-discussion': 'design-in-progress',
	'create-structure-outline': 'structure-in-progress',
	'iterate-structure-outline': 'structure-in-progress',
	'create-plan': 'plan-in-progress',
	'iterate-plan': 'plan-in-progress',
	'setup-worktree': 'in-dev',
	'implement-plan': 'in-dev',
	'implement-outline': 'in-dev',
	'iterate-implementation': 'in-dev',
	'describe-pr': undefined,
}

const EVENT_REPAIRABLE_SESSION_STATUSES: SessionStatus[] = [
	'lost',
	'waiting_for_usage_limit',
	'failed',
	'interrupted',
	'ready_for_input',
	'launching',
	'resuming',
]

function provesActiveExecution(eventType: string, role: string): boolean {
	return (
		(eventType === 'message' && role === 'assistant') ||
		(eventType === 'thinking' && role === 'assistant') ||
		(eventType === 'tool_call' && role === 'assistant') ||
		(eventType === 'tool_result' && role === 'user')
	)
}

function extractSkillName(toolName: string | null | undefined, toolInputJson: unknown): RpiSkillName | undefined {
	const normalizedToolName = toolName?.toLowerCase()
	if (normalizedToolName !== 'skill' || !toolInputJson) {
		return undefined
	}

	try {
		const rawToolInput: unknown = typeof toolInputJson === 'string' ? JSON.parse(toolInputJson) : toolInputJson
		const toolInput = Option.getOrUndefined(Schema.decodeUnknownOption(SkillToolInput)(rawToolInput))
		let skillName = toolInput?.skill ?? toolInput?.name
		if (!skillName) return undefined

		if (skillName.includes(':')) {
			skillName = skillName.split(':').pop()
		}

		return Option.getOrUndefined(Schema.decodeUnknownOption(RpiSkillName)(skillName))
	} catch {
		return undefined
	}
}

/**
 * The daemon can re-send an insert with an `id` it already persisted (the recovered-thinking replay,
 * or the oRPC retry plugin re-sending a committed write), so a pkey collision means this exact event
 * is already saved.
 */
async function insertConversationEventIdempotently(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	values: typeof conversationEvents.$inferInsert,
): Promise<{ eventId: string; alreadyPersisted: boolean }> {
	const [inserted] = await tx
		.insert(conversationEvents)
		.values(values)
		.onConflictDoNothing({ target: conversationEvents.id })
		.returning({ id: conversationEvents.id })
	if (inserted) return { eventId: inserted.id, alreadyPersisted: false }
	if (!values.id) throw new Error('duplicate conversation event has no eventId')
	return { eventId: values.id, alreadyPersisted: true }
}

export const createEventProcedure = daemonBase.sessions.events.create.handler(async ({ input, context, errors }) => {
	const skillName = extractSkillName(input.toolName, input.toolInputJson)
	const rpiLabel = skillName ? skillToLabel[skillName] : undefined
	const advanceStatus = skillName ? SKILL_TO_STATUS[skillName] : undefined
	const { userId, hostId } = context.auth
	const content = stripNullBytes(input.content)
	const toolInputJson = stripNullBytes(input.toolInputJson)
	const toolResultContent = stripNullBytes(input.toolResultContent)
	const { services } = context
	const { db } = services

	try {
		const txResult = await db.transaction(async (tx) => {
			const session = await lockSessionDaemonRuns(tx, input.sessionId, { userId, hostId }, Date.now(), [
				'id',
				'task_id',
				'resource_owner_user_id',
			])

			if (!session) {
				throw errors.NOT_FOUND()
			}

			const insertedEvent = await insertConversationEventIdempotently(tx, {
				id: input.eventId,
				session_id: input.sessionId,
				resource_owner_user_id: session.resource_owner_user_id,
				task_id: session.task_id,
				coding_agent_session_id: input.codingAgentSessionId,
				coding_agent_event_id: input.codingAgentEventId,
				event_type: input.eventType,
				role: input.role,
				content,
				tool_call_id: input.toolCallId,
				tool_name: input.toolName,
				tool_input_json: toolInputJson,
				parent_tool_use_id: input.parentToolUseId,
				tool_result_for_id: input.toolResultForId,
				tool_result_content: toolResultContent,
				input_tokens: input.inputTokens,
				output_tokens: input.outputTokens,
			})

			// The side effects below already ran on the first insert; skip them so we don't double-count.
			if (insertedEvent.alreadyPersisted) {
				logger.info(
					{ sessionId: input.sessionId, eventId: input.eventId },
					'Duplicate conversation event id — idempotent no-op (CORE-1634)',
				)
				const txid = await getTxId(tx)
				return {
					eventId: insertedEvent.eventId,
					txid,
					taskId: session.task_id,
					resourceOwnerUserId: session.resource_owner_user_id,
					duplicate: true,
				}
			}

			// A missing row (e.g. a concurrent delete) is a real error, not a silent crash.
			let nextNumEvents = 1
			if (session.id) {
				const [currentSession] = await tx
					.select({ num_events: sessions.num_events })
					.from(sessions)
					.where(eq(sessions.id, input.sessionId))
				if (!currentSession) {
					throw new Error(`Session ${input.sessionId} not found while incrementing num_events`)
				}
				nextNumEvents = currentSession.num_events + 1
			}
			const sessionUpdateFields: PgUpdateSetSource<typeof sessions> = {
				last_activity_at: BigInt(Date.now()),
				num_events: nextNumEvents,
			}
			if (provesActiveExecution(input.eventType, input.role)) {
				sessionUpdateFields.status = sql<SessionStatus>`CASE
						WHEN ${sessions.status} IN (${sql.join(
							EVENT_REPAIRABLE_SESSION_STATUSES.map((status) => sql`${status}`),
							sql`, `,
						)}) THEN 'running'
						ELSE ${sessions.status}
					END`
				sessionUpdateFields.error_message = sql<string | null>`CASE
						WHEN ${sessions.status} IN (${sql.join(
							EVENT_REPAIRABLE_SESSION_STATUSES.map((status) => sql`${status}`),
							sql`, `,
						)}) THEN NULL
						ELSE ${sessions.error_message}
					END`
			}

			// Sub-agent messages carry their own smaller token counts, which would overwrite the
			// session's context window.
			if (input.inputTokens !== undefined && input.outputTokens !== undefined && !input.parentToolUseId) {
				sessionUpdateFields.context_window_tokens = input.inputTokens + input.outputTokens
			}

			await tx.update(sessions).set(sessionUpdateFields).where(eq(sessions.id, input.sessionId))

			if (rpiLabel) {
				logger.debug({ sessionId: input.sessionId, label: rpiLabel }, 'Appending RPI label to session')
				const labels = sql`COALESCE(${decodeLegacyJsonb(sessions.labels)}, '[]'::jsonb)`
				await tx.execute(sql`
					UPDATE sessions
					SET labels = CASE
						WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(${labels}) elem WHERE elem->>'name' = ${rpiLabel.name})
						THEN ${labels}
						ELSE ${labels} || jsonb_build_array(jsonb_build_object('name', ${rpiLabel.name}::text, 'title', ${rpiLabel.title}::text))
					END
					WHERE id = ${input.sessionId}
				`)
				logger.info({ sessionId: input.sessionId, label: rpiLabel }, 'RPI label appended to session')
			}

			const txid = await getTxId(tx)

			return {
				eventId: insertedEvent.eventId,
				txid,
				taskId: session.task_id,
				resourceOwnerUserId: session.resource_owner_user_id,
				duplicate: false,
			}
		})

		if (!txResult.duplicate && advanceStatus && txResult.taskId) {
			await advanceLinearStatus(services, txResult.taskId, advanceStatus)
		}

		return {
			eventId: txResult.eventId,
			transactionId: txResult.txid,
		}
	} catch (error: unknown) {
		logger.error(error, 'Failed to create event')
		throw error
	}
})

async function advanceLinearStatus(services: Services, taskId: string, advanceStatus: string): Promise<void> {
	try {
		const { db, linear } = services
		const [task] = await db
			.select({ ticketId: tasks.ticket_id, ticketProvider: tasks.ticket_provider })
			.from(tasks)
			.where(eq(tasks.id, taskId))
			.limit(1)

		const ticketId = task?.ticketId
		if (task?.ticketProvider !== 'linear' || !ticketId) {
			return
		}

		await linear.updateIssueStatus(ticketId, advanceStatus)
		logger.info({ ticketId, advanceStatus }, 'Auto-advanced Linear issue status')
	} catch (error) {
		logger.error(
			{ error, taskId, advanceStatus, error_type: 'linear_auto_advance_status' },
			'Linear auto-advance failed (non-blocking)',
		)
	}
}
