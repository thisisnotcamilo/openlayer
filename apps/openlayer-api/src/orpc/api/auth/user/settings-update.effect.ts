import { linearIntegrations } from '@openlayer/db/tables/linear-integrations'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { sql } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { Effect } from 'effect'

import { requireInstanceSettingsRow } from '../../../../db/organization-settings'
import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../../effect-base'
import { resolveEffectiveMetricsCollection } from '../../../user-settings-defaults'

export const updateUserSettingsEffectProcedure = effectOrpcBase.auth.user.settings.update.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId } = context.auth

	const [orgRows, linearRows] = yield* Effect.all(
		[
			postgres.query(
				postgres.client
					.select()
					.from(organizationSettings)

					.limit(1),
			),
			postgres.query(
				postgres.client
					.select()
					.from(linearIntegrations)

					.limit(1),
			),
		],
		{ concurrency: 'unbounded' },
	).pipe(
		Effect.tapError((e) => Effect.logError(e)),
		Effect.catchTags({
			PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
		}),
	)

	const org = requireInstanceSettingsRow(orgRows)
	const linearIntegration = linearRows[0] ?? null
	if (input.experimentalSubagentsEnabled && !org.experimental_subagents_enabled) {
		return yield* Effect.fail(
			errors.FEATURE_DISABLED_BY_ORG({
				data: { message: 'Your organization has disabled this feature' },
			}),
		)
	}
	if (input.haikuResearchSubagentsEnabled && !org.haiku_research_subagents_enabled) {
		return yield* Effect.fail(
			errors.FEATURE_DISABLED_BY_ORG({
				data: { message: 'Your organization has disabled this feature' },
			}),
		)
	}

	const updateSet: PgUpdateSetSource<typeof userSettings> = {
		updated_at: BigInt(Date.now()),
	}
	if (input.theme !== undefined) updateSet.theme = input.theme
	if (input.experimentalSubagentsEnabled !== undefined)
		updateSet.experimental_subagents_enabled = input.experimentalSubagentsEnabled
	if (input.claudeCodeEffectRuntimeEnabled !== undefined)
		updateSet.claude_code_effect_runtime_enabled = input.claudeCodeEffectRuntimeEnabled
	if (input.haikuResearchSubagentsEnabled !== undefined)
		updateSet.haiku_research_subagents_enabled = input.haikuResearchSubagentsEnabled
	if (input.defaultModel !== undefined) updateSet.default_model = input.defaultModel
	if (input.defaultAgent !== undefined) updateSet.default_agent = input.defaultAgent
	if (input.preferBatchQueueDelivery !== undefined)
		updateSet.prefer_batch_queue_delivery = input.preferBatchQueueDelivery
	if (input.sidebarVariant !== undefined) updateSet.sidebar_variant = input.sidebarVariant
	if (input.showTaskPhaseLabels !== undefined) updateSet.show_task_phase_labels = input.showTaskPhaseLabels
	// Projects V2 access only turns on. `false` from older clients is accepted and ignored.
	if (input.projectsV2Enabled === true) updateSet.projects_v2_enabled = true
	if (input.experiments !== undefined)
		updateSet.experiment_flags = sql`${userSettings.experiment_flags} || ${JSON.stringify(input.experiments)}::jsonb`
	if (input.onboardingDismissedAt !== undefined)
		updateSet.onboarding_dismissed_at =
			input.onboardingDismissedAt === null ? null : BigInt(input.onboardingDismissedAt)

	const { row } = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const [row] = yield* tx.query(
					tx.client
						.insert(userSettings)
						.values({
							user_id: userId,
							theme: input.theme ?? 'vercel-dark-vscode',
							experimental_subagents_enabled: input.experimentalSubagentsEnabled ?? false,
							claude_code_effect_runtime_enabled: input.claudeCodeEffectRuntimeEnabled ?? false,
							haiku_research_subagents_enabled: input.haikuResearchSubagentsEnabled ?? false,
							default_model: input.defaultModel ?? 'opus',
							default_agent: input.defaultAgent ?? 'claude',
							prefer_batch_queue_delivery: input.preferBatchQueueDelivery ?? true,
							sidebar_variant: input.sidebarVariant ?? 'flat',
							show_task_phase_labels: input.showTaskPhaseLabels ?? false,
							projects_v2_enabled: input.projectsV2Enabled === true,
							experiment_flags: input.experiments ?? {},
							onboarding_dismissed_at:
								input.onboardingDismissedAt === undefined || input.onboardingDismissedAt === null
									? null
									: BigInt(input.onboardingDismissedAt),
						})
						.onConflictDoUpdate({
							target: [userSettings.user_id],
							set: updateSet,
						})
						.returning(),
				)
				return { row }
			}),
		)
		.pipe(
			Effect.tap(() => Effect.logInfo('User settings updated').pipe(Effect.annotateLogs({ userId }))),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	if (!row) {
		return yield* Effect.fail(errors.INTERNAL_SERVER_ERROR({ data: { message: 'Failed to upsert user settings' } }))
	}

	return {
		effective: {
			experimentalSubagentsEnabled: org.experimental_subagents_enabled && row.experimental_subagents_enabled,
			claudeCodeEffectRuntimeEnabled: row.claude_code_effect_runtime_enabled,
			haikuResearchSubagentsEnabled: org.haiku_research_subagents_enabled && row.haiku_research_subagents_enabled,
			linearEnabled: org.linear_integration_enabled && !!linearIntegration && !linearIntegration.needs_reauth,
		},
		userSettings: {
			theme: row.theme,
			experimentalSubagentsEnabled: row.experimental_subagents_enabled,
			claudeCodeEffectRuntimeEnabled: row.claude_code_effect_runtime_enabled,
			haikuResearchSubagentsEnabled: row.haiku_research_subagents_enabled,
			defaultModel: row.default_model,
			defaultAgent: row.default_agent,
			preferBatchQueueDelivery: row.prefer_batch_queue_delivery,
			sidebarVariant: row.sidebar_variant,
			showTaskPhaseLabels: row.show_task_phase_labels,
			projectsV2Enabled: row.projects_v2_enabled,
			experiments: row.experiment_flags,
			onboardingDismissedAt: row.onboarding_dismissed_at === null ? null : Number(row.onboarding_dismissed_at),
			firstTaskCompletedAt: row.first_task_completed_at === null ? null : Number(row.first_task_completed_at),
			firstStructuredWorkflowCompletedAt:
				row.first_structured_workflow_completed_at === null
					? null
					: Number(row.first_structured_workflow_completed_at),
			firstInboundCommentReceivedAt:
				row.first_inbound_comment_received_at === null ? null : Number(row.first_inbound_comment_received_at),
		},
		orgSettings: {
			experimentalSubagentsEnabled: org.experimental_subagents_enabled,
			haikuResearchSubagentsEnabled: org.haiku_research_subagents_enabled,
			linearIntegrationEnabled: org.linear_integration_enabled,
			multiplayerPromptingEnabled: org.multiplayer_prompting_enabled,
			enableCreatingPubliclyShareableLinks: org.enable_creating_publicly_shareable_links,
			commitTrackingEnabled: resolveEffectiveMetricsCollection(
				org.commit_tracking_enabled,
				row.metrics_advanced_enabled,
			),
		},
	}
})
