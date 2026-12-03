import { linearIntegrations } from '@openlayer/db/tables/linear-integrations'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { requireInstanceSettingsRow } from '../../../db/organization-settings'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'
import { resolveEffectiveMetricsCollection, USER_SETTINGS_DEFAULTS } from '../../user-settings-defaults'

export const daemonGetSettingsEffectProcedure = effectOrpcDaemonBase.settings.get.effect(function* ({
	context,
	errors,
}) {
	const postgres = yield* PostgresDb

	const { userId } = context.auth

	const result = yield* Effect.all(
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
			const linearIntegration = linearRows[0]

			return {
				experimentalSubagentsEnabled: org.experimental_subagents_enabled && user.experimental_subagents_enabled,
				claudeCodeEffectRuntimeEnabled: user.claude_code_effect_runtime_enabled,
				haikuResearchSubagentsEnabled:
					org.haiku_research_subagents_enabled && user.haiku_research_subagents_enabled,
				linearEnabled: org.linear_integration_enabled && !!linearIntegration && !linearIntegration.needs_reauth,
				commitTrackingEnabled: resolveEffectiveMetricsCollection(
					org.commit_tracking_enabled,
					user.metrics_advanced_enabled,
				),
				// Org-wide: the member exclusion does not apply to pull request tracking.
				prTrackingEnabled: org.pr_tracking_enabled,
			}
		}),
		Effect.tapError((e) => Effect.logError(e)),
		Effect.catchTags({
			PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
		}),
	)

	yield* Effect.logInfo('Daemon settings fetched').pipe(Effect.annotateLogs({ userId }))

	return result
})
