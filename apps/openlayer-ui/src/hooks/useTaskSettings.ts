import { and, createOptimisticAction, eq, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import type { TaskUserSettingsCollection } from '@/collections/electric/task-user-settings'
import type { TasksCollection } from '@/collections/electric/tasks'
import type { QueryTaskUserSettingsCollection } from '@/collections/query/task-user-settings'
import type { QueryTasksCollection } from '@/collections/query/tasks'
import { useSyncInternal } from '@/components/providers/SyncProvider'
import type { OpenlayerApiClient } from '@/orpc/client'

interface TaskLike {
	id: string
	resource_owner_user_id?: string | null
	default_working_directory?: string | null
	auto_advance_questions_to_research: boolean
	auto_advance_research_to_design: boolean
	auto_advance_after_plan: boolean
	auto_advance_worktree_to_implementation: boolean
	auto_advance_implementation_to_pr: boolean
	slack_notifications_enabled: boolean
}

interface UseTaskSettingsOptions {
	task: TaskLike | undefined
	userId: string | undefined
	taskUserSettingsCollection: TaskUserSettingsCollection | QueryTaskUserSettingsCollection
	tasksCollection: TasksCollection | QueryTasksCollection
	api: Pick<OpenlayerApiClient, 'tasks'>
}

export function useTaskSettings({
	task,
	userId,
	taskUserSettingsCollection,
	tasksCollection,
	api,
}: UseTaskSettingsOptions) {
	const { confirmTx } = useSyncInternal()

	const { data: taskUserSettingsData } = useLiveQuery(
		(q) => {
			if (!task?.id || !userId) return undefined
			return q
				.from({ settings: taskUserSettingsCollection })
				.where(({ settings }) => and(eq(settings.task_id, task.id), eq(settings.user_id, userId)))
		},
		[taskUserSettingsCollection, task?.id, userId],
	)
	const userSettings = taskUserSettingsData?.[0]

	const isOwner = !!task && !!userId && task.resource_owner_user_id === userId

	const settings = useMemo(() => {
		if (!task) {
			return {
				autoAdvanceQuestionsToResearch: false,
				autoAdvanceResearchToDesign: false,
				autoAdvanceAfterPlan: false,
				autoAdvanceWorktreeToImplementation: false,
				autoAdvanceImplementationToPr: false,
				slackNotificationsEnabled: true,
			}
		}
		if (isOwner) {
			return {
				autoAdvanceQuestionsToResearch: task.auto_advance_questions_to_research,
				autoAdvanceResearchToDesign: task.auto_advance_research_to_design,
				autoAdvanceAfterPlan: task.auto_advance_after_plan,
				autoAdvanceWorktreeToImplementation: task.auto_advance_worktree_to_implementation,
				autoAdvanceImplementationToPr: task.auto_advance_implementation_to_pr,
				slackNotificationsEnabled: task.slack_notifications_enabled,
			}
		}
		return {
			autoAdvanceQuestionsToResearch:
				userSettings?.auto_advance_questions_to_research ?? task.auto_advance_questions_to_research,
			autoAdvanceResearchToDesign:
				userSettings?.auto_advance_research_to_design ?? task.auto_advance_research_to_design,
			autoAdvanceAfterPlan: userSettings?.auto_advance_after_plan ?? task.auto_advance_after_plan,
			autoAdvanceWorktreeToImplementation:
				userSettings?.auto_advance_worktree_to_implementation ?? task.auto_advance_worktree_to_implementation,
			autoAdvanceImplementationToPr:
				userSettings?.auto_advance_implementation_to_pr ?? task.auto_advance_implementation_to_pr,
			slackNotificationsEnabled: task.slack_notifications_enabled,
		}
	}, [task, isOwner, userSettings])

	const updateDefaultWorkingDirectory = useMemo(() => {
		return createOptimisticAction<{
			taskId: string
			defaultWorkingDirectory: string
		}>({
			onMutate: ({ taskId, defaultWorkingDirectory }) => {
				if (isOwner) {
					tasksCollection.update(taskId, (draft) => {
						draft.default_working_directory = defaultWorkingDirectory
					})
				} else if (userSettings) {
					taskUserSettingsCollection.update(userSettings.id, (draft) => {
						draft.working_directory = defaultWorkingDirectory
					})
				} else if (task && userId) {
					const now = BigInt(Date.now())
					taskUserSettingsCollection.insert({
						id: crypto.randomUUID(),
						task_id: taskId,
						user_id: userId,
						working_directory: defaultWorkingDirectory,
						host_id: null,
						workspace_base_directory: null,
						workspace_materialized_at: null,
						auto_advance_questions_to_research: task.auto_advance_questions_to_research,
						auto_advance_research_to_design: task.auto_advance_research_to_design,
						auto_advance_after_plan: task.auto_advance_after_plan,
						auto_advance_worktree_to_implementation: task.auto_advance_worktree_to_implementation,
						auto_advance_implementation_to_pr: task.auto_advance_implementation_to_pr,
						created_at: now,
						updated_at: now,
					})
				}
			},
			mutationFn: async ({ taskId, defaultWorkingDirectory }) => {
				const response = await api.tasks.update({ taskId, defaultWorkingDirectory })
				if (isOwner) {
					await confirmTx.tasks(response.transactionId)
				} else {
					await confirmTx.taskUserSettings(response.transactionId)
				}
				return response
			},
		})
	}, [
		isOwner,
		userSettings,
		tasksCollection,
		taskUserSettingsCollection,
		api,
		task,
		userId,
		confirmTx.tasks,
		confirmTx.taskUserSettings,
	])

	const updateAutoAdvance = useMemo(() => {
		return createOptimisticAction<{
			taskId: string
			autoAdvanceQuestionsToResearch?: boolean
			autoAdvanceResearchToDesign?: boolean
			autoAdvanceAfterPlan?: boolean
			autoAdvanceWorktreeToImplementation?: boolean
			autoAdvanceImplementationToPr?: boolean
		}>({
			onMutate: ({
				taskId,
				autoAdvanceQuestionsToResearch,
				autoAdvanceResearchToDesign,
				autoAdvanceAfterPlan,
				autoAdvanceWorktreeToImplementation,
				autoAdvanceImplementationToPr,
			}) => {
				if (isOwner) {
					if (autoAdvanceQuestionsToResearch !== undefined) {
						tasksCollection.update(taskId, (draft) => {
							draft.auto_advance_questions_to_research = autoAdvanceQuestionsToResearch
						})
					}
					if (autoAdvanceResearchToDesign !== undefined) {
						tasksCollection.update(taskId, (draft) => {
							draft.auto_advance_research_to_design = autoAdvanceResearchToDesign
						})
					}
					if (autoAdvanceAfterPlan !== undefined) {
						tasksCollection.update(taskId, (draft) => {
							draft.auto_advance_after_plan = autoAdvanceAfterPlan
						})
					}
					if (autoAdvanceWorktreeToImplementation !== undefined) {
						tasksCollection.update(taskId, (draft) => {
							draft.auto_advance_worktree_to_implementation = autoAdvanceWorktreeToImplementation
						})
					}
					if (autoAdvanceImplementationToPr !== undefined) {
						tasksCollection.update(taskId, (draft) => {
							draft.auto_advance_implementation_to_pr = autoAdvanceImplementationToPr
						})
					}
				} else if (userSettings) {
					if (autoAdvanceQuestionsToResearch !== undefined) {
						taskUserSettingsCollection.update(userSettings.id, (draft) => {
							draft.auto_advance_questions_to_research = autoAdvanceQuestionsToResearch
						})
					}
					if (autoAdvanceResearchToDesign !== undefined) {
						taskUserSettingsCollection.update(userSettings.id, (draft) => {
							draft.auto_advance_research_to_design = autoAdvanceResearchToDesign
						})
					}
					if (autoAdvanceAfterPlan !== undefined) {
						taskUserSettingsCollection.update(userSettings.id, (draft) => {
							draft.auto_advance_after_plan = autoAdvanceAfterPlan
						})
					}
					if (autoAdvanceWorktreeToImplementation !== undefined) {
						taskUserSettingsCollection.update(userSettings.id, (draft) => {
							draft.auto_advance_worktree_to_implementation = autoAdvanceWorktreeToImplementation
						})
					}
					if (autoAdvanceImplementationToPr !== undefined) {
						taskUserSettingsCollection.update(userSettings.id, (draft) => {
							draft.auto_advance_implementation_to_pr = autoAdvanceImplementationToPr
						})
					}
				} else if (task && userId) {
					// Non-owner without existing row: optimistic insert so the transaction
					// registers a mutation and commit() proceeds to call mutationFn
					const now = BigInt(Date.now())
					taskUserSettingsCollection.insert({
						id: crypto.randomUUID(),
						task_id: taskId,
						user_id: userId,
						working_directory: null, // null means "no per-user preference"; readers fall through to settingsStore.defaultDirectory
						auto_advance_questions_to_research:
							autoAdvanceQuestionsToResearch ?? task.auto_advance_questions_to_research,
						auto_advance_research_to_design:
							autoAdvanceResearchToDesign ?? task.auto_advance_research_to_design,
						auto_advance_after_plan: autoAdvanceAfterPlan ?? task.auto_advance_after_plan,
						auto_advance_worktree_to_implementation:
							autoAdvanceWorktreeToImplementation ?? task.auto_advance_worktree_to_implementation,
						auto_advance_implementation_to_pr:
							autoAdvanceImplementationToPr ?? task.auto_advance_implementation_to_pr,
						host_id: null,
						workspace_base_directory: null,
						workspace_materialized_at: null,
						created_at: now,
						updated_at: now,
					})
				}
			},
			mutationFn: async ({
				taskId,
				autoAdvanceQuestionsToResearch,
				autoAdvanceResearchToDesign,
				autoAdvanceAfterPlan,
				autoAdvanceWorktreeToImplementation,
				autoAdvanceImplementationToPr,
			}) => {
				const response = await api.tasks.update({
					taskId,
					autoAdvanceQuestionsToResearch,
					autoAdvanceResearchToDesign,
					autoAdvanceAfterPlan,
					autoAdvanceWorktreeToImplementation,
					autoAdvanceImplementationToPr,
				})
				if (isOwner) {
					await confirmTx.tasks(response.transactionId)
				} else {
					await confirmTx.taskUserSettings(response.transactionId)
				}
				return response
			},
		})
	}, [isOwner, userSettings, tasksCollection, taskUserSettingsCollection, api, task, userId, confirmTx.tasks])

	const updateSlackNotificationsEnabled = useMemo(() => {
		return createOptimisticAction<{
			taskId: string
			slackNotificationsEnabled: boolean
		}>({
			onMutate: ({ taskId, slackNotificationsEnabled }) => {
				tasksCollection.update(taskId, (draft) => {
					draft.slack_notifications_enabled = slackNotificationsEnabled
				})
			},
			mutationFn: async ({ taskId, slackNotificationsEnabled }) => {
				const response = await api.tasks.update({ taskId, slackNotificationsEnabled })
				await confirmTx.tasks(response.transactionId)
				return response
			},
		})
	}, [tasksCollection, api.tasks, confirmTx.tasks])

	return {
		settings,
		updateAutoAdvance,
		updateDefaultWorkingDirectory,
		updateSlackNotificationsEnabled,
		isOwner,
		userWorkingDirectory: isOwner ? null : (userSettings?.working_directory ?? null),
		// Non-owners use task_user_settings.working_directory, which exists only after they create a session.
		taskWorkingDirectory: isOwner
			? (task?.default_working_directory ?? null)
			: (userSettings?.working_directory ?? null),
		userHostId: userSettings?.host_id ?? null,
		userWorkspaceBaseDirectory: userSettings?.workspace_base_directory ?? null,
		hasUserSettings: !isOwner && !!userSettings,
	}
}
