import { tasks } from '@openlayer/db/tables/tasks'
import { and, eq, getTableColumns } from 'drizzle-orm'
import { Effect } from 'effect'

import { getTxId } from '../../../db/get-tx-id'
import { insertDefaultTeamShare, rowWasInserted } from '../../../db/task-default-share'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../effect-base'

export const saveTaskDraftProcedure = effectOrpcBase.tasks.saveDraft.effect(function* ({ input, context, errors }) {
	const postgres = yield* PostgresDb
	const { userId } = context.auth
	const updatedAt = BigInt(yield* Effect.clockWith((clock) => clock.currentTimeMillis))

	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const [saved] = yield* tx.query(
					tx.client
						.insert(tasks)
						.values({
							id: input.id,
							name: input.name,
							slug: input.slug,
							default_working_directory: input.defaultWorkingDirectory,
							created_by: userId,
							resource_owner_user_id: userId,
							ticket_id: input.ticketId,
							ticket_description: input.ticketDescription,
							ticket_provider: input.ticketProvider,
							github_connection_id: input.githubConnectionId,
							ticket_repository_id: input.ticketRepositoryId,
							ticket_repository_full_name: input.ticketRepositoryFullName,
							workflow_type: input.workflowType,
							worktree_timing: input.worktreeTiming,
							auto_advance_questions_to_research: input.autoAdvanceQuestionsToResearch,
							auto_advance_research_to_design: input.autoAdvanceResearchToDesign,
							auto_advance_plan_to_worktree: input.autoAdvanceAfterPlan,
							auto_advance_worktree_to_implementation: input.autoAdvanceWorktreeToImplementation,
							auto_advance_implementation_to_pr: input.autoAdvanceImplementationToPr,
							is_draft: true,
						})
						.onConflictDoUpdate({
							target: tasks.id,
							set: {
								name: input.name,
								slug: input.slug,
								default_working_directory: input.defaultWorkingDirectory,
								ticket_id: input.ticketId,
								ticket_description: input.ticketDescription,
								ticket_provider: input.ticketProvider,
								github_connection_id: input.githubConnectionId,
								ticket_repository_id: input.ticketRepositoryId,
								ticket_repository_full_name: input.ticketRepositoryFullName,
								workflow_type: input.workflowType,
								worktree_timing: input.worktreeTiming,
								auto_advance_questions_to_research: input.autoAdvanceQuestionsToResearch,
								auto_advance_research_to_design: input.autoAdvanceResearchToDesign,
								auto_advance_plan_to_worktree: input.autoAdvanceAfterPlan,
								auto_advance_worktree_to_implementation: input.autoAdvanceWorktreeToImplementation,
								auto_advance_implementation_to_pr: input.autoAdvanceImplementationToPr,
								updated_at: updatedAt,
							},
							setWhere: and(
								eq(tasks.resource_owner_user_id, userId),
								eq(tasks.is_draft, true),
								eq(tasks.archived, false),
							),
						})
						.returning({ ...getTableColumns(tasks), inserted: rowWasInserted }),
				)

				if (!saved) return { result: 'draft-id-unavailable' as const }
				const { inserted, ...task } = saved

				if (inserted) {
					yield* tx.run(() => insertDefaultTeamShare(tx.client, { taskId: task.id, ownerUserId: userId }))
				}

				return { result: 'saved' as const, transactionId: yield* tx.run(() => getTxId(tx.client)), task }
			}),
		)
		.pipe(
			Effect.tapError((error) =>
				Effect.logError('Failed to save task draft', error).pipe(Effect.annotateLogs({ taskId: input.id })),
			),
			Effect.annotateLogs({ error_type: 'task_draft_save', taskId: input.id }),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
			Effect.withSpan('tasks.save_draft', { attributes: { task_id: input.id } }),
		)
})
