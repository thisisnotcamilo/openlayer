import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'

export const getOrgSettingsEffectProcedure =
	effectOrpcBaseForOrganizationAdmin.auth.admin.organizations.settings.get.effect(function* ({ errors }) {
		const postgres = yield* PostgresDb
		return yield* postgres.query(postgres.client.select().from(organizationSettings)).pipe(
			Effect.flatMap(([row]) => (row ? Effect.succeed(row) : Effect.fail(errors.INTERNAL_SERVER_ERROR()))),
			Effect.map((row) => ({
				experimentalSubagentsEnabled: row.experimental_subagents_enabled,
				haikuResearchSubagentsEnabled: row.haiku_research_subagents_enabled,
				linearIntegrationEnabled: row.linear_integration_enabled,
				slackIntegrationEnabled: row.slack_integration_enabled,
				githubIntegrationEnabled: row.github_integration_enabled,
				multiplayerPromptingEnabled: row.multiplayer_prompting_enabled,
				defaultTaskShareLevel: row.default_task_share_level,
				enableCreatingPubliclyShareableLinks: row.enable_creating_publicly_shareable_links,
				commitTrackingEnabled: row.commit_tracking_enabled,
				prTrackingEnabled: row.pr_tracking_enabled,
				advancedMetricsVisibleToAllMembers: row.advanced_metrics_visible_to_all_members,
			})),
			Effect.tap(() => Effect.logInfo('Organization settings fetched')),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)
	})
