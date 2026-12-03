import { artifactOperationsLog } from '@openlayer/db/tables/artifact-operations-log'
import { artifactVersions } from '@openlayer/db/tables/artifact-versions'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { taskUserSettings } from '@openlayer/db/tables/task-user-settings'
import { tasks } from '@openlayer/db/tables/tasks'
import { ORPCError } from '@orpc/server'
import { eq } from 'drizzle-orm'

import { getTxId } from '../../../db/get-tx-id'
import { checkTaskWritePermission, type TaskWithAuth } from '../../../db/task-auth'
import { logger } from '../../../logger'
import { apiBase, isOrganizationAdmin } from '../../base'

export const updateTaskProcedure = apiBase.tasks.update.handler(async ({ input, context, errors }) => {
	const {
		taskId,
		name,
		defaultWorkingDirectory,
		setupStatus,
		setupDetails,
		slug,
		ticketId,
		ticketDescription,
		ticketProvider,
		githubConnectionId,
		ticketRepositoryId,
		ticketRepositoryFullName,
		workflowType,
		autoAdvanceQuestionsToResearch,
		autoAdvanceResearchToDesign,
		autoAdvanceAfterPlan,
		autoAdvanceWorktreeToImplementation,
		autoAdvanceImplementationToPr,
		slackNotificationsEnabled,
	} = input
	const { services } = context
	const { db } = services

	// Same-org admins may force-rename tasks they neither own nor hold an ACL on.
	// The bypass is deliberately narrow: it only applies when `name` is the sole
	// field being changed — any other (owner-only or user-settings) field present
	// disqualifies it.
	const isAdmin = isOrganizationAdmin(context.auth)
	const onlyNameChanged =
		name !== undefined &&
		defaultWorkingDirectory === undefined &&
		setupStatus === undefined &&
		setupDetails === undefined &&
		slug === undefined &&
		ticketId === undefined &&
		ticketDescription === undefined &&
		ticketProvider === undefined &&
		githubConnectionId === undefined &&
		ticketRepositoryId === undefined &&
		ticketRepositoryFullName === undefined &&
		workflowType === undefined &&
		autoAdvanceQuestionsToResearch === undefined &&
		autoAdvanceResearchToDesign === undefined &&
		autoAdvanceAfterPlan === undefined &&
		autoAdvanceWorktreeToImplementation === undefined &&
		autoAdvanceImplementationToPr === undefined &&
		slackNotificationsEnabled === undefined

	try {
		const txResult = await db.transaction(async (tx) => {
			const taskCheck = await checkTaskWritePermission(tx, taskId, context.auth.userId)

			// The authorized task to operate on. For the admin name-override path we
			// re-load the task independently (checkTaskWritePermission returns
			// `not_found` for a same-org task the caller can't access).
			let effectiveTask: TaskWithAuth
			let adminNameOverride = false
			if (!taskCheck.ok) {
				if (isAdmin && onlyNameChanged) {
					const [adminTask] = await tx
						.select({
							id: tasks.id,
							slug: tasks.slug,
							resource_owner_user_id: tasks.resource_owner_user_id,
							default_working_directory: tasks.default_working_directory,
							auto_advance_questions_to_research: tasks.auto_advance_questions_to_research,
							auto_advance_research_to_design: tasks.auto_advance_research_to_design,
							auto_advance_plan_to_worktree: tasks.auto_advance_plan_to_worktree,
							auto_advance_worktree_to_implementation: tasks.auto_advance_worktree_to_implementation,
							auto_advance_implementation_to_pr: tasks.auto_advance_implementation_to_pr,
							ticket_provider: tasks.ticket_provider,
							github_connection_id: tasks.github_connection_id,
							ticket_repository_id: tasks.ticket_repository_id,
						})
						.from(tasks)
						.where(eq(tasks.id, taskId))
						.limit(1)
					if (!adminTask) {
						throw errors.NOT_FOUND({ data: { message: 'Task not found' } })
					}
					effectiveTask = adminTask
					adminNameOverride = true
				} else if (taskCheck.reason === 'not_found') {
					throw errors.NOT_FOUND({ data: { message: 'Task not found' } })
				} else {
					throw errors.FORBIDDEN({ data: { message: 'Write permission required on task' } })
				}
			} else {
				effectiveTask = taskCheck.task
			}

			if (effectiveTask.slug && slug !== undefined && slug !== effectiveTask.slug) {
				throw errors.BAD_REQUEST({
					data: { message: 'Task slug cannot be changed once set (required for permalinks)' },
				})
			}

			const isOwner = effectiveTask.resource_owner_user_id === context.auth.userId

			let userSettingsHandledSeparately = false
			const hasUserSettingsFields =
				defaultWorkingDirectory !== undefined ||
				autoAdvanceQuestionsToResearch !== undefined ||
				autoAdvanceResearchToDesign !== undefined ||
				autoAdvanceAfterPlan !== undefined ||
				autoAdvanceWorktreeToImplementation !== undefined ||
				autoAdvanceImplementationToPr !== undefined

			const hasTaskOnlyFields =
				name !== undefined ||
				slug !== undefined ||
				setupStatus !== undefined ||
				setupDetails !== undefined ||
				ticketId !== undefined ||
				ticketDescription !== undefined ||
				ticketProvider !== undefined ||
				githubConnectionId !== undefined ||
				ticketRepositoryId !== undefined ||
				ticketRepositoryFullName !== undefined ||
				workflowType !== undefined ||
				// Slack mute is a task-level, owner-only field (it gates owner-filtered automations for the task).
				slackNotificationsEnabled !== undefined

			if (!isOwner) {
				if (hasTaskOnlyFields && !adminNameOverride) {
					throw errors.FORBIDDEN({
						data: { message: 'Only task owners can update name, slug, setupStatus, or setupDetails' },
					})
				}

				if (hasUserSettingsFields) {
					userSettingsHandledSeparately = true

					const insertWorkingDirectory = defaultWorkingDirectory ?? null
					const insertQuestionsToResearch =
						autoAdvanceQuestionsToResearch ?? effectiveTask.auto_advance_questions_to_research
					const insertResearchToDesign =
						autoAdvanceResearchToDesign ?? effectiveTask.auto_advance_research_to_design
					const insertAutoAdvanceAfterPlan =
						autoAdvanceAfterPlan ?? effectiveTask.auto_advance_plan_to_worktree
					const insertWorktreeToImplementation =
						autoAdvanceWorktreeToImplementation ?? effectiveTask.auto_advance_worktree_to_implementation
					const insertImplementationToPr =
						autoAdvanceImplementationToPr ?? effectiveTask.auto_advance_implementation_to_pr
					const userSettingsUpdates: Partial<typeof taskUserSettings.$inferInsert> = {}
					if (defaultWorkingDirectory !== undefined)
						userSettingsUpdates.working_directory = defaultWorkingDirectory
					if (autoAdvanceQuestionsToResearch !== undefined)
						userSettingsUpdates.auto_advance_questions_to_research = autoAdvanceQuestionsToResearch
					if (autoAdvanceResearchToDesign !== undefined)
						userSettingsUpdates.auto_advance_research_to_design = autoAdvanceResearchToDesign
					if (autoAdvanceAfterPlan !== undefined)
						userSettingsUpdates.auto_advance_plan_to_worktree = autoAdvanceAfterPlan
					if (autoAdvanceWorktreeToImplementation !== undefined)
						userSettingsUpdates.auto_advance_worktree_to_implementation =
							autoAdvanceWorktreeToImplementation
					if (autoAdvanceImplementationToPr !== undefined)
						userSettingsUpdates.auto_advance_implementation_to_pr = autoAdvanceImplementationToPr

					await tx
						.insert(taskUserSettings)
						.values({
							task_id: taskId,
							user_id: context.auth.userId,
							working_directory: insertWorkingDirectory,
							auto_advance_questions_to_research: insertQuestionsToResearch,
							auto_advance_research_to_design: insertResearchToDesign,
							auto_advance_plan_to_worktree: insertAutoAdvanceAfterPlan,
							auto_advance_worktree_to_implementation: insertWorktreeToImplementation,
							auto_advance_implementation_to_pr: insertImplementationToPr,
						})
						.onConflictDoUpdate({
							target: [taskUserSettings.user_id, taskUserSettings.task_id],
							set: userSettingsUpdates,
						})
				}
			}

			const mergedTicketProvider = ticketProvider === undefined ? effectiveTask.ticket_provider : ticketProvider
			const mergedGitHubConnectionId =
				githubConnectionId === undefined ? effectiveTask.github_connection_id : githubConnectionId
			const mergedTicketRepositoryId =
				ticketRepositoryId === undefined ? effectiveTask.ticket_repository_id : ticketRepositoryId
			const hasGitHubConnection = mergedGitHubConnectionId !== null
			const hasGitHubRepository = mergedTicketRepositoryId !== null
			if (
				hasGitHubConnection !== hasGitHubRepository ||
				(mergedTicketProvider === 'github' && !hasGitHubConnection) ||
				(mergedTicketProvider !== 'github' && hasGitHubConnection)
			) {
				throw errors.BAD_REQUEST({ data: { message: 'GitHub ticket identity is incomplete or stale' } })
			}

			const updates: Partial<typeof tasks.$inferInsert> = {}
			if (name !== undefined) updates.name = name
			if (setupStatus !== undefined) updates.setup_status = setupStatus
			if (setupDetails !== undefined) updates.setup_details = setupDetails
			if (slug !== undefined) updates.slug = slug
			if (ticketId !== undefined) updates.ticket_id = ticketId
			if (ticketDescription !== undefined) updates.ticket_description = ticketDescription
			if (ticketProvider !== undefined) updates.ticket_provider = ticketProvider
			if (githubConnectionId !== undefined) updates.github_connection_id = githubConnectionId
			if (ticketRepositoryId !== undefined) updates.ticket_repository_id = ticketRepositoryId
			if (ticketRepositoryFullName !== undefined) updates.ticket_repository_full_name = ticketRepositoryFullName
			if (workflowType !== undefined) updates.workflow_type = workflowType
			if (slackNotificationsEnabled !== undefined) updates.slack_notifications_muted = !slackNotificationsEnabled
			if (!userSettingsHandledSeparately) {
				if (defaultWorkingDirectory !== undefined) updates.default_working_directory = defaultWorkingDirectory
				if (autoAdvanceQuestionsToResearch !== undefined)
					updates.auto_advance_questions_to_research = autoAdvanceQuestionsToResearch
				if (autoAdvanceResearchToDesign !== undefined)
					updates.auto_advance_research_to_design = autoAdvanceResearchToDesign
				if (autoAdvanceAfterPlan !== undefined) updates.auto_advance_plan_to_worktree = autoAdvanceAfterPlan
				if (autoAdvanceWorktreeToImplementation !== undefined)
					updates.auto_advance_worktree_to_implementation = autoAdvanceWorktreeToImplementation
				if (autoAdvanceImplementationToPr !== undefined)
					updates.auto_advance_implementation_to_pr = autoAdvanceImplementationToPr
			}

			if (Object.keys(updates).length === 0) {
				if (userSettingsHandledSeparately) {
					return { txid: await getTxId(tx) }
				}
				throw errors.BAD_REQUEST({ data: { message: 'No fields to update' } })
			}

			const [result] = await tx.update(tasks).set(updates).where(eq(tasks.id, taskId)).returning()

			if (!result) {
				throw errors.INTERNAL_SERVER_ERROR({ data: { message: 'Failed to update task' } })
			}

			if (slug && !effectiveTask.slug) {
				await tx.update(artifacts).set({ task_slug: slug }).where(eq(artifacts.task_id, taskId))

				await tx.update(artifactVersions).set({ task_slug: slug }).where(eq(artifactVersions.task_id, taskId))

				await tx
					.update(artifactOperationsLog)
					.set({ task_slug: slug })
					.where(eq(artifactOperationsLog.task_id, taskId))
			}

			return { txid: await getTxId(tx) }
		})
		return {
			transactionId: txResult.txid,
			success: true,
		}
	} catch (error: unknown) {
		if (error instanceof ORPCError) {
			throw error
		}
		logger.error('Failed to update task')
		logger.error(error)
		throw errors.INTERNAL_SERVER_ERROR()
	}
})
