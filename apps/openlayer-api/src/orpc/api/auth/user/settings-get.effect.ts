import { linearIntegrations } from '@openlayer/db/tables/linear-integrations'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { requireInstanceSettingsRow } from '../../../../db/organization-settings'
import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../../effect-base'
import { resolveEffectiveMetricsCollection, USER_SETTINGS_DEFAULTS } from '../../../user-settings-defaults'

export const getUserSettingsEffectProcedure = effectOrpcBase.auth.user.settings.get.effect(function* ({
	context,
	errors,
}) {
	const postgres = yield* PostgresDb

	const { userId } = context.auth

	return yield* Effect.all(
		[
			postgres.query(postgres.client.select().from(userSettings).where(eq(userSettings.user_id, userId))),
			postgres.query(postgres.client.select().from(organizationSettings)),
			postgres.query(
				postgres.client
					.select()
					.from(linearIntegrations)

					.limit(1),
			),
		],
		{ concurrency: 'unbounded' },
	).pipe(
		Effect.map(([userRows, orgRows, linearRows]) => {
			const user = userRows[0] ?? USER_SETTINGS_DEFAULTS
			const org = requireInstanceSettingsRow(orgRows)
			const linearIntegration = linearRows[0] ?? null
			return {
				effective: {
					experimentalSubagentsEnabled:
						org.experimental_subagents_enabled && user.experimental_subagents_enabled,
					claudeCodeEffectRuntimeEnabled: user.claude_code_effect_runtime_enabled,
					haikuResearchSubagentsEnabled:
						org.haiku_research_subagents_enabled && user.haiku_research_subagents_enabled,
					linearEnabled:
						org.linear_integration_enabled && !!linearIntegration && !linearIntegration.needs_reauth,
				},
				userSettings: {
					theme: user.theme,
					experimentalSubagentsEnabled: user.experimental_subagents_enabled,
					claudeCodeEffectRuntimeEnabled: user.claude_code_effect_runtime_enabled,
					haikuResearchSubagentsEnabled: user.haiku_research_subagents_enabled,
					defaultModel: user.default_model,
					defaultAgent: user.default_agent,
					preferBatchQueueDelivery: user.prefer_batch_queue_delivery,
					sidebarVariant: user.sidebar_variant,
					showTaskPhaseLabels: user.show_task_phase_labels,
					projectsV2Enabled: user.projects_v2_enabled,
					experiments: user.experiment_flags,
					onboardingDismissedAt:
						user.onboarding_dismissed_at === null ? null : Number(user.onboarding_dismissed_at),
					firstTaskCompletedAt:
						user.first_task_completed_at === null ? null : Number(user.first_task_completed_at),
					firstStructuredWorkflowCompletedAt:
						user.first_structured_workflow_completed_at === null
							? null
							: Number(user.first_structured_workflow_completed_at),
					firstInboundCommentReceivedAt:
						user.first_inbound_comment_received_at === null
							? null
							: Number(user.first_inbound_comment_received_at),
				},
				orgSettings: {
					experimentalSubagentsEnabled: org.experimental_subagents_enabled,
					haikuResearchSubagentsEnabled: org.haiku_research_subagents_enabled,
					linearIntegrationEnabled: org.linear_integration_enabled,
					multiplayerPromptingEnabled: org.multiplayer_prompting_enabled,
					enableCreatingPubliclyShareableLinks: org.enable_creating_publicly_shareable_links,
					commitTrackingEnabled: resolveEffectiveMetricsCollection(
						org.commit_tracking_enabled,
						user.metrics_advanced_enabled,
					),
				},
				linearNeedsReauth: linearIntegration?.needs_reauth ?? false,
			}
		}),
		Effect.tap(() => Effect.logInfo('User settings fetched').pipe(Effect.annotateLogs({ userId }))),
		Effect.tapError((e) => Effect.logError(e)),
		Effect.catchTags({
			PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
		}),
	)
})
