import { isEffortSupported, isFastModeSupported } from '@openlayer/ai/config'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskWorkspaceSetupForHost } from '@openlayer/db/tables/task-workspace-setup-for-host'
import { tasks } from '@openlayer/db/tables/tasks'
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'

import { createSessionForLaunch } from '../../../db/create-session-for-launch'
import { getTxId } from '../../../db/get-tx-id'
import { validateHostOwnership } from '../../../db/host-auth'
import { checkSessionWritePermission, checkTaskWritePermission } from '../../../db/task-auth'
import { upsertTaskUserSettingsForSession } from '../../../db/upsert-task-user-settings-for-session'
import { upsertWorkspaceSetupRowForTaskSession } from '../../../db/upsert-workspace-setup-row-for-task-session'
import { tryEnsureSessionStreamHydrated } from '../../../effects/services/durable-streams/streams'
import { runSessionTitleGenerationAsync } from '../../../lib/session-title-generation'
import {
	resolveWorkspaceSessionWorkingDirectory,
	resolveWorkspaceSpecForHost,
} from '../../../lib/workspace-setup/resolve-workspace-spec-for-host'
import { logger } from '../../../logger'
import { apiBase } from '../../base'

export const launchSessionProcedure = apiBase.sessions.launch.handler(async ({ input, context, errors }) => {
	const {
		id,
		eventId,
		draftId,
		taskId,
		title,
		text,
		workingDirectory,
		repositoryDirectory,
		hostId,
		codingAgent,
		provider,
		model,
		effort,
		fastMode,
		permissionsMode,
		updateTaskDefaultWorkingDirectory,
	} = input

	if (!isEffortSupported(codingAgent, provider, model, effort)) {
		throw new ORPCError('BAD_REQUEST', {
			message: `effort=${effort} not supported for ${codingAgent}/${provider}/${model}`,
		})
	}
	if (!isFastModeSupported(codingAgent, provider, model, fastMode)) {
		throw new ORPCError('BAD_REQUEST', {
			message: `fastMode not supported for ${codingAgent}/${provider}/${model}`,
		})
	}
	const { services } = context
	const { db } = services

	try {
		const txResult = await db.transaction(async (tx) => {
			let result: typeof sessions.$inferSelect | undefined
			let forceTaskUserWorkingDirectoryUpdate = false

			if (draftId) {
				if (taskId) {
					await tx
						.select({ id: tasks.id })
						.from(tasks)
						.where(eq(tasks.id, taskId))
						.limit(1)
						.for('no key update')
				}
				const [existing] = await tx.select().from(sessions).where(eq(sessions.id, draftId)).for('no key update')

				if (!existing) {
					throw errors.NOT_FOUND({ data: { message: 'Draft session not found' } })
				}

				const writeCheck = await checkSessionWritePermission(tx, existing, context.auth.userId)
				if (!writeCheck.ok && writeCheck.reason === 'not_found') {
					throw errors.NOT_FOUND({ data: { message: 'Draft session not found' } })
				}
				if (!writeCheck.ok) {
					throw errors.FORBIDDEN({ data: { message: 'Write permission required on session' } })
				}

				if (existing.status !== 'draft') {
					throw errors.BAD_REQUEST({ data: { message: 'Session is not a draft' } })
				}

				const hostValid = await validateHostOwnership(tx, hostId, context.auth.userId)
				if (!hostValid) {
					throw errors.FORBIDDEN({ data: { message: 'Host not found or not owned by user' } })
				}

				let resourceOwnerUserId = existing.resource_owner_user_id
				const isTaskChanging = taskId !== undefined && taskId !== existing.task_id

				if (isTaskChanging && taskId !== null) {
					const targetTaskCheck = await checkTaskWritePermission(tx, taskId, context.auth.userId)
					if (!targetTaskCheck.ok) {
						if (targetTaskCheck.reason === 'not_found') {
							throw errors.NOT_FOUND({ data: { message: 'Target task not found' } })
						}
						throw errors.FORBIDDEN({ data: { message: 'Write permission required on target task' } })
					}
					resourceOwnerUserId = targetTaskCheck.task.resource_owner_user_id ?? existing.resource_owner_user_id
				}

				const [updated] = await tx
					.update(sessions)
					.set({
						task_id: taskId ?? existing.task_id,
						resource_owner_user_id: resourceOwnerUserId,
						status: 'ready_for_launch',
						title,
						prompt: text,
						coding_agent: codingAgent,
						provider,
						model,
						effort: effort ?? null,
						fast_mode: fastMode ?? false,
						working_directory: workingDirectory.trim(),
						host_id: hostId,
						permissions_mode: permissionsMode,
						num_events: 1,
					})
					.where(eq(sessions.id, draftId))
					.returning()

				result = updated

				if (result) {
					const conversationEventValues: typeof conversationEvents.$inferInsert = {
						session_id: result.id,
						resource_owner_user_id: result.resource_owner_user_id,
						task_id: result.task_id,
						event_type: 'message',
						role: 'user',
						content: text,
						user_id: context.auth.userId,
					}
					if (eventId) conversationEventValues.id = eventId
					await tx.insert(conversationEvents).values(conversationEventValues)
				}
			} else {
				let resourceOwnerUserId = context.auth.userId

				if (taskId) {
					const taskCheck = await checkTaskWritePermission(tx, taskId, context.auth.userId)
					if (!taskCheck.ok) {
						if (taskCheck.reason === 'not_found') {
							throw errors.NOT_FOUND({ data: { message: 'Task not found' } })
						}
						throw errors.FORBIDDEN({ data: { message: 'Write permission required on task' } })
					}
					resourceOwnerUserId = taskCheck.task.resource_owner_user_id ?? context.auth.userId
				}

				const hostValid = await validateHostOwnership(tx, hostId, context.auth.userId)
				if (!hostValid) {
					throw errors.FORBIDDEN({ data: { message: 'Host not found or not owned by user' } })
				}

				result = await createSessionForLaunch(tx, {
					id: id ?? undefined,
					eventId: eventId ?? undefined,
					taskId: taskId ?? null,
					resourceOwnerUserId,
					createdBy: context.auth.userId,
					title,
					prompt: text,
					workingDirectory,
					hostId,
					codingAgent,
					provider,
					model,
					effort: effort ?? undefined,
					fastMode: fastMode ?? undefined,
					permissionsMode,
				})
			}

			if (!result) {
				throw errors.INTERNAL_SERVER_ERROR({ data: { message: 'Unable to create/update session' } })
			}

			let ticketId: string | null = null
			let taskName: string | null = null
			const effectiveTaskId = result.task_id
			if (effectiveTaskId) {
				const [task] = await tx
					.select({
						ticket_id: tasks.ticket_id,
						name: tasks.name,
						workspace_id: tasks.workspace_id,
						workspace_spec: tasks.workspace_spec,
						worktree_timing: tasks.worktree_timing,
					})
					.from(tasks)
					.where(eq(tasks.id, effectiveTaskId))
					.limit(1)
				ticketId = task?.ticket_id ?? null
				taskName = task?.name ?? null
				if (!task) throw errors.NOT_FOUND({ data: { message: 'Task not found' } })
				if (task.workspace_id !== null) {
					throw errors.BAD_REQUEST({
						data: { message: 'Project-backed tasks require sessions.v2.create' },
					})
				}
				let workspaceSpecForHost = task.workspace_spec
				let hostHasSetupRow = false
				try {
					if (task.worktree_timing === 'now' && task.workspace_spec) {
						const [existingSetup] = await tx
							.select({
								resolvedWorkspaceSpec: taskWorkspaceSetupForHost.resolved_workspace_spec,
							})
							.from(taskWorkspaceSetupForHost)
							.where(
								and(
									eq(taskWorkspaceSetupForHost.task_id, effectiveTaskId),
									eq(taskWorkspaceSetupForHost.host_id, hostId),
								),
							)
							.limit(1)
						hostHasSetupRow = existingSetup !== undefined
						// Rows written before resolved_workspace_spec existed ran setup from
						// the shared task spec, so a host with a row launches with that spec
						// instead of asking for repository locations again.
						workspaceSpecForHost = existingSetup
							? (existingSetup.resolvedWorkspaceSpec ?? task.workspace_spec)
							: resolveWorkspaceSpecForHost({
									workspaceSpec: task.workspace_spec,
									repositoryDirectory,
								})
					}
				} catch (error) {
					throw errors.BAD_REQUEST({
						data: { message: error instanceof Error ? error.message : 'Invalid repository directory' },
					})
				}
				const setupResult = await upsertWorkspaceSetupRowForTaskSession(tx, {
					taskId: effectiveTaskId,
					hostId,
					workspaceSpec: workspaceSpecForHost,
					// Never rewrite an existing row from a launch: filling a legacy row
					// here would reset its finished setup state and re-run setup.
					initializeMissingMapping: task.worktree_timing === 'now' && !hostHasSetupRow,
				})
				if (workspaceSpecForHost && task.worktree_timing === 'now') {
					forceTaskUserWorkingDirectoryUpdate = setupResult.materialized
					const sessionWorkingDirectory = resolveWorkspaceSessionWorkingDirectory(
						workspaceSpecForHost,
						workingDirectory,
					)
					const [updatedSession] = await tx
						.update(sessions)
						.set({ working_directory: sessionWorkingDirectory })
						.where(eq(sessions.id, result.id))
						.returning()
					if (!updatedSession) {
						throw errors.INTERNAL_SERVER_ERROR({
							data: { message: 'Unable to update session workspace' },
						})
					}
					result = updatedSession
				}
			}

			// Seed per-user settings from the final canonical session directory. Existing
			// preferences change only when requested or when a new host mapping was created.
			if (effectiveTaskId && result.resource_owner_user_id !== context.auth.userId) {
				await upsertTaskUserSettingsForSession(tx, {
					taskId: effectiveTaskId,
					userId: context.auth.userId,
					workingDirectory: result.working_directory,
					hostId,
					updateExistingDirectory:
						forceTaskUserWorkingDirectoryUpdate || (updateTaskDefaultWorkingDirectory ?? false),
				})
			}

			const txid = await getTxId(tx)

			return {
				session: result,
				txid,
				ticketId,
				taskName,
			}
		})

		if (!txResult.session.title && text) {
			void runSessionTitleGenerationAsync(db, {
				sessionId: txResult.session.id,
				userId: txResult.session.created_by,
				prompt: text,
				ticketId: txResult.ticketId,
				taskName: txResult.taskName,
			})
		}

		await tryEnsureSessionStreamHydrated(txResult.session.id, db, 'launch')

		return {
			transactionId: txResult.txid,
			session: txResult.session,
		}
	} catch (error: unknown) {
		if (error instanceof ORPCError) {
			throw error
		}
		logger.error(error, 'Failed to launch session')
		throw errors.INTERNAL_SERVER_ERROR({})
	}
})
