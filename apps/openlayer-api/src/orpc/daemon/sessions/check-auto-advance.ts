import { artifacts } from '@openlayer/db/tables/artifacts'
import { type SessionLabel, sessions } from '@openlayer/db/tables/sessions'
import { taskUserSettings } from '@openlayer/db/tables/task-user-settings'
import { tasks } from '@openlayer/db/tables/tasks'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { decodeLegacyJsonbString } from '@openlayer/db/utils/jsonb-parser'
import type { NextStepSuggestion } from '@openlayer/db/zodschemas/next-step'
import type { TaskWorkflowType, WorktreeTiming } from '@openlayer/schemas/effect/taskconfiguration'
import { and, eq, gt, not, sql } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'

import { createSessionForLaunch } from '../../../db/create-session-for-launch'
import { decodeLegacyJsonb } from '../../../lib/legacy-jsonb'
import { logger } from '../../../logger'

interface AutoAdvanceTransition {
	taskFlag:
		| 'auto_advance_questions_to_research'
		| 'auto_advance_research_to_design'
		| 'auto_advance_plan_to_worktree'
		| 'auto_advance_worktree_to_implementation'
		| 'auto_advance_implementation_to_pr'
	label: string
	artifactFrontmatterType?: string
	dedupLabel: string
	launchTitle: string
	launchLabel: string
	launchLabelTitle: string
	skill: string
	promptSuffix?: string
}

const transitions: AutoAdvanceTransition[] = [
	{
		taskFlag: 'auto_advance_questions_to_research',
		label: 'rpi:research-questions',
		artifactFrontmatterType: 'research-questions',
		dedupLabel: 'rpi:research',
		launchTitle: 'Research',
		launchLabel: 'rpi:research',
		launchLabelTitle: 'research',
		skill: 'rpi:create-research',
	},
	{
		taskFlag: 'auto_advance_research_to_design',
		label: 'rpi:research',
		artifactFrontmatterType: 'research',
		dedupLabel: 'rpi:design',
		launchTitle: 'Design Discussion',
		launchLabel: 'rpi:design',
		launchLabelTitle: 'design',
		skill: 'rpi:create-design-discussion',
	},
	{
		taskFlag: 'auto_advance_plan_to_worktree',
		label: 'rpi:plan',
		dedupLabel: 'rpi:worktree-setup',
		launchTitle: 'Worktree Setup',
		launchLabel: 'rpi:worktree-setup',
		launchLabelTitle: 'worktree-setup',
		skill: 'rpi:setup-worktree',
		promptSuffix:
			'- just perform the task without checking with the user or confirming paths, use your best judgement',
	},
	{
		taskFlag: 'auto_advance_worktree_to_implementation',
		label: 'rpi:worktree-setup',
		dedupLabel: 'rpi:implementation',
		launchTitle: 'Implementation',
		launchLabel: 'rpi:implementation',
		launchLabelTitle: 'implementation',
		skill: 'rpi:implement-plan',
		promptSuffix: '- implement all phases consecutively without pausing between phases, commit after each phase',
	},
	{
		taskFlag: 'auto_advance_implementation_to_pr',
		label: 'rpi:implementation',
		dedupLabel: 'rpi:describe-pr',
		launchTitle: 'Describe PR',
		launchLabel: 'rpi:describe-pr',
		launchLabelTitle: 'describe-pr',
		skill: 'rpi:describe-pr',
	},
]

const PLAN_TO_IMPLEMENTATION_TRANSITION_OVERRIDE = {
	dedupLabel: 'rpi:implementation',
	launchTitle: 'Implementation',
	launchLabel: 'rpi:implementation',
	launchLabelTitle: 'implementation',
	skill: 'rpi:implement-plan',
	promptSuffix: '- implement all phases consecutively without pausing between phases, commit after each phase',
} satisfies Partial<AutoAdvanceTransition>

const RESEARCH_TO_PRD_TRANSITION_OVERRIDE = {
	dedupLabel: 'rpi:design-prd',
	launchTitle: 'Product Requirements Doc',
	launchLabel: 'rpi:design-prd',
	launchLabelTitle: 'design-prd',
	skill: 'rpi:create-prd',
} satisfies Partial<AutoAdvanceTransition>

function maybeOverrideAutoAdvanceTransitionFromTaskWorktreeTiming(
	transition: AutoAdvanceTransition,
	worktreeTiming: WorktreeTiming | null,
): AutoAdvanceTransition {
	const isPlanToWorktreeTransition = transition.taskFlag === 'auto_advance_plan_to_worktree'
	const shouldSkipDeferredWorktree = worktreeTiming === 'now' || worktreeTiming === 'never'

	if (!isPlanToWorktreeTransition || !shouldSkipDeferredWorktree) {
		return transition
	}

	return {
		...transition,
		...PLAN_TO_IMPLEMENTATION_TRANSITION_OVERRIDE,
	}
}

function maybeOverrideAutoAdvanceTransitionFromTaskWorkflowType(
	transition: AutoAdvanceTransition,
	workflowType: TaskWorkflowType | null,
): AutoAdvanceTransition {
	const isResearchToDesignTransition = transition.taskFlag === 'auto_advance_research_to_design'
	const shouldRouteResearchToPrd = workflowType === 'prd_tdd'

	if (!isResearchToDesignTransition || !shouldRouteResearchToPrd) {
		return transition
	}

	return {
		...transition,
		...RESEARCH_TO_PRD_TRANSITION_OVERRIDE,
	}
}

export async function checkAutoAdvance(db: PostgresJsDatabase, sessionId: string) {
	try {
		const [session] = await db
			.select({
				id: sessions.id,
				task_id: sessions.task_id,
				labels: sessions.labels,
				created_at: sessions.created_at,
				archived: sessions.archived,
				working_directory: sessions.working_directory,
				host_id: sessions.host_id,
				permissions_mode: sessions.permissions_mode,
				model: sessions.model,
				effort: sessions.effort,
				fast_mode: sessions.fast_mode,
				provider: sessions.provider,
				coding_agent: sessions.coding_agent,
				resource_owner_user_id: sessions.resource_owner_user_id,
				created_by: sessions.created_by,
				task_auto_advance_questions: tasks.auto_advance_questions_to_research,
				task_auto_advance_research: tasks.auto_advance_research_to_design,
				task_auto_advance_plan_to_worktree: tasks.auto_advance_plan_to_worktree,
				task_auto_advance_worktree_to_impl: tasks.auto_advance_worktree_to_implementation,
				task_auto_advance_impl_to_pr: tasks.auto_advance_implementation_to_pr,
				task_workflow_type: tasks.workflow_type,
				task_worktree_timing: tasks.worktree_timing,
				user_settings_row_id: taskUserSettings.id,
				user_auto_advance_questions: taskUserSettings.auto_advance_questions_to_research,
				user_auto_advance_research: taskUserSettings.auto_advance_research_to_design,
				user_auto_advance_plan_to_worktree: taskUserSettings.auto_advance_plan_to_worktree,
				user_auto_advance_worktree_to_impl: taskUserSettings.auto_advance_worktree_to_implementation,
				user_auto_advance_impl_to_pr: taskUserSettings.auto_advance_implementation_to_pr,
				task_slug: tasks.slug,
				task_name: tasks.name,
				user_default_model: userSettings.default_model,
			})
			.from(sessions)
			.leftJoin(tasks, eq(sessions.task_id, tasks.id))
			.leftJoin(
				taskUserSettings,
				and(eq(taskUserSettings.task_id, sessions.task_id), eq(taskUserSettings.user_id, sessions.created_by)),
			)
			.leftJoin(userSettings, eq(userSettings.user_id, sessions.created_by))
			.where(eq(sessions.id, sessionId))
			.limit(1)

		if (!session || !session.task_id) {
			logger.debug({ sessionId }, 'Auto-advance: skipped — no session or no task_id')
			return
		}

		const labels = (decodeLegacyJsonbString(session.labels) ?? []) as SessionLabel[]

		// The owner's task_user_settings auto-advance values are seeded with schema defaults
		// at task creation, so they must not shadow the owner's task-level choices.
		const isOwner = session.created_by === session.resource_owner_user_id
		const resolveFlag = (userVal: boolean | null, taskVal: boolean | null) =>
			isOwner ? taskVal : (userVal ?? taskVal)

		const taskFlags: Record<AutoAdvanceTransition['taskFlag'], boolean | null> = {
			auto_advance_questions_to_research: resolveFlag(
				session.user_auto_advance_questions,
				session.task_auto_advance_questions,
			),
			auto_advance_research_to_design: resolveFlag(
				session.user_auto_advance_research,
				session.task_auto_advance_research,
			),
			auto_advance_plan_to_worktree: resolveFlag(
				session.user_auto_advance_plan_to_worktree,
				session.task_auto_advance_plan_to_worktree,
			),
			auto_advance_worktree_to_implementation: resolveFlag(
				session.user_auto_advance_worktree_to_impl,
				session.task_auto_advance_worktree_to_impl,
			),
			auto_advance_implementation_to_pr: resolveFlag(
				session.user_auto_advance_impl_to_pr,
				session.task_auto_advance_impl_to_pr,
			),
		}

		for (const baseTransition of transitions) {
			const workflowTransition = maybeOverrideAutoAdvanceTransitionFromTaskWorkflowType(
				baseTransition,
				session.task_workflow_type,
			)
			const transition = maybeOverrideAutoAdvanceTransitionFromTaskWorktreeTiming(
				workflowTransition,
				session.task_worktree_timing,
			)

			if (!taskFlags[transition.taskFlag]) {
				continue
			}

			if (!labels.some((l) => l.name === transition.label)) {
				continue
			}

			logger.debug(
				{ sessionId, taskId: session.task_id, transition: transition.taskFlag },
				'Auto-advance: matched transition, checking artifact and dedup',
			)

			let suggestedDirectory: string | undefined

			if (transition.artifactFrontmatterType) {
				const [artifact] = await db
					.select({ id: artifacts.id })
					.from(artifacts)
					.where(
						and(
							eq(artifacts.task_id, session.task_id),
							eq(
								sql`${decodeLegacyJsonb(artifacts.frontmatter)} ->> 'type'`,
								transition.artifactFrontmatterType,
							),
						),
					)
					.limit(1)

				if (!artifact) {
					logger.debug(
						{ sessionId, taskId: session.task_id, type: transition.artifactFrontmatterType },
						'Auto-advance: skipped — no artifact with matching frontmatter type',
					)
					continue
				}
			} else {
				const [currentSession] = await db
					.select({ next_step_suggestions: sessions.next_step_suggestions })
					.from(sessions)
					.where(eq(sessions.id, sessionId))
					.limit(1)

				const suggestions = decodeLegacyJsonbString(currentSession?.next_step_suggestions) as
					| NextStepSuggestion[]
					| null
					| undefined
				const nextStep = suggestions
					?.map((suggestion) => suggestion.extraction)
					.find((extraction) => extraction?.type === 'next_step_found')

				if (nextStep?.type !== 'next_step_found') {
					logger.debug(
						{ sessionId, taskId: session.task_id },
						'Auto-advance: skipped — no next_step_found in extraction results',
					)
					continue
				}

				suggestedDirectory = nextStep.suggestedDirectory
			}

			// Only siblings created after the source session and not archived count as blocking,
			// so a rewound (newer) source can still auto-advance past an older labeled sibling.
			const siblingRows = await db
				.select({ id: sessions.id, labels: sessions.labels })
				.from(sessions)
				.where(
					and(
						eq(sessions.task_id, session.task_id),
						not(eq(sessions.archived, true)),
						gt(sessions.created_at, session.created_at),
					),
				)

			const hasDedupLabel = siblingRows.some((row) =>
				((decodeLegacyJsonbString(row.labels) ?? []) as SessionLabel[]).some(
					(l) => l.name === transition.dedupLabel,
				),
			)

			if (hasDedupLabel) {
				logger.debug(
					{ sessionId, taskId: session.task_id, dedupLabel: transition.dedupLabel },
					'Auto-advance: skipped — session with dedup label already exists',
				)
				continue
			}

			const taskSlug = session.task_slug || session.task_name
			let prompt = `use the ${transition.skill} skill for .openlayer/tasks/${taskSlug}`
			if (transition.promptSuffix) prompt += ` ${transition.promptSuffix}`

			logger.info(
				{ sessionId, taskId: session.task_id, taskSlug, transition: transition.taskFlag },
				`Auto-advancing: ${transition.label} → ${transition.launchTitle}`,
			)
			const currentTaskId = session.task_id

			const lockedSourceSession = await db.transaction(async (tx) => {
				await tx
					.select({ id: tasks.id })
					.from(tasks)
					.where(eq(tasks.id, currentTaskId))
					.limit(1)
					.for('no key update')

				const [currentSession] = await tx
					.select({
						task_id: sessions.task_id,
						resource_owner_user_id: sessions.resource_owner_user_id,
						created_by: sessions.created_by,
						working_directory: sessions.working_directory,
						host_id: sessions.host_id,
						coding_agent: sessions.coding_agent,
						provider: sessions.provider,
						model: sessions.model,
						effort: sessions.effort,
						fast_mode: sessions.fast_mode,
						permissions_mode: sessions.permissions_mode,
					})
					.from(sessions)
					.where(eq(sessions.id, sessionId))
					.limit(1)
					.for('no key update')

				if (!currentSession || currentSession.task_id !== currentTaskId) return null

				await createSessionForLaunch(tx, {
					taskId: currentSession.task_id,
					resourceOwnerUserId: currentSession.resource_owner_user_id,
					createdBy: currentSession.created_by,
					title: session.task_name
						? `${transition.launchLabelTitle}: ${session.task_name}`
						: transition.launchLabelTitle,
					prompt,
					workingDirectory: suggestedDirectory || currentSession.working_directory,
					hostId: currentSession.host_id,
					codingAgent: currentSession.coding_agent ?? 'claude',
					provider: currentSession.provider ?? 'anthropic',
					model: currentSession.model ?? session.user_default_model ?? 'opus',
					effort: currentSession.effort ?? undefined,
					fastMode: currentSession.fast_mode ?? undefined,
					permissionsMode: currentSession.permissions_mode ?? 'default',
					labels: [{ name: transition.launchLabel, title: transition.launchLabelTitle }],
				})
				return currentSession
			})

			if (!lockedSourceSession) {
				logger.debug({ sessionId }, 'Auto-advance: skipped because the source session moved tasks')
				return
			}

			if (suggestedDirectory && session.task_id) {
				await db
					.update(tasks)
					.set({ default_working_directory: suggestedDirectory })
					.where(eq(tasks.id, session.task_id))
			}

			// Disable the flag so it does not silently re-fire on future rewinds. Best-effort:
			// a failure here must never undo or mask the successful creation.
			try {
				if (isOwner) {
					await db
						.update(tasks)
						.set({ [transition.taskFlag]: false })
						.where(eq(tasks.id, session.task_id))
				} else {
					if (session.user_settings_row_id !== null) {
						await db
							.update(taskUserSettings)
							.set({ [transition.taskFlag]: false })
							.where(
								and(
									eq(taskUserSettings.task_id, session.task_id),
									eq(taskUserSettings.user_id, session.created_by),
								),
							)
					} else {
						await db.insert(taskUserSettings).values({
							task_id: session.task_id,
							user_id: session.created_by,
							auto_advance_questions_to_research:
								transition.taskFlag === 'auto_advance_questions_to_research'
									? false
									: (taskFlags.auto_advance_questions_to_research ?? false),
							auto_advance_research_to_design:
								transition.taskFlag === 'auto_advance_research_to_design'
									? false
									: (taskFlags.auto_advance_research_to_design ?? false),
							auto_advance_plan_to_worktree:
								transition.taskFlag === 'auto_advance_plan_to_worktree'
									? false
									: (taskFlags.auto_advance_plan_to_worktree ?? false),
							auto_advance_worktree_to_implementation:
								transition.taskFlag === 'auto_advance_worktree_to_implementation'
									? false
									: (taskFlags.auto_advance_worktree_to_implementation ?? false),
							auto_advance_implementation_to_pr:
								transition.taskFlag === 'auto_advance_implementation_to_pr'
									? false
									: (taskFlags.auto_advance_implementation_to_pr ?? false),
						})
					}
				}
			} catch (err) {
				logger.warn(
					{ err, sessionId, taskFlag: transition.taskFlag },
					'Auto-advance: failed to disable flag after creation',
				)
			}

			logger.info(
				{ sessionId, taskId: session.task_id },
				`Auto-advance: ${transition.launchTitle} session created successfully`,
			)
			return
		}

		logger.debug({ sessionId }, 'Auto-advance: no matching transition found')
	} catch (err) {
		logger.error({ err, sessionId }, 'Auto-advance check failed')
	}
}
