export interface TaskSettingsTask {
	resource_owner_user_id?: string | null
	auto_advance_questions_to_research: boolean
	auto_advance_research_to_design: boolean
	auto_advance_after_plan: boolean
	auto_advance_worktree_to_implementation: boolean
	auto_advance_implementation_to_pr: boolean
	slack_notifications_enabled: boolean
}

export interface TaskSettingsUserOverride {
	auto_advance_questions_to_research?: boolean | null
	auto_advance_research_to_design?: boolean | null
	auto_advance_after_plan?: boolean | null
	auto_advance_worktree_to_implementation?: boolean | null
	auto_advance_implementation_to_pr?: boolean | null
}

export function isTaskOwner(task: TaskSettingsTask | undefined, userId: string | undefined): boolean {
	return !!task && !!userId && task.resource_owner_user_id === userId
}

/**
 * The settings that apply for `userId`: the task's own for its owner; for anyone else their
 * `task_user_settings` row, falling back to the task's value per field.
 */
export function resolveTaskSettings(
	task: TaskSettingsTask | undefined,
	userId: string | undefined,
	userSettings: TaskSettingsUserOverride | undefined,
) {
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
	if (isTaskOwner(task, userId)) {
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
}
