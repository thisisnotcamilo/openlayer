import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { Effect } from 'effect'

import { requireInstanceSettingsRow } from '../../../../db/organization-settings'
import { isInMetricsAudience } from '../../../../effects/services/metrics/metrics-audience'
import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { isOrganizationAdmin } from '../../../base'
import { effectOrpcBase } from '../../../effect-base'

export const getUserInfoEffectProcedure = effectOrpcBase.auth.user.info.effect(function* ({ context, errors }) {
	const postgres = yield* PostgresDb

	const { userId } = context.auth

	const settings = yield* postgres
		.query(
			postgres.client
				.select({
					commitTrackingEnabled: organizationSettings.commit_tracking_enabled,
					prTrackingEnabled: organizationSettings.pr_tracking_enabled,
					advancedMetricsVisibleToAllMembers: organizationSettings.advanced_metrics_visible_to_all_members,
				})
				.from(organizationSettings),
		)
		.pipe(
			Effect.map(requireInstanceSettingsRow),
			Effect.tap(() => Effect.logInfo('Fetched user info').pipe(Effect.annotateLogs({ userId }))),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	const isAdmin = isOrganizationAdmin(context.auth)

	return {
		userId: context.auth.userId,
		role: context.auth.role,
		roles: [context.auth.role],
		advancedMetricsVisible: isInMetricsAudience({
			isAdmin,
			visibleToAllMembers: settings.advancedMetricsVisibleToAllMembers,
		}),
		commitTrackingEnabled: settings.commitTrackingEnabled,
		prTrackingEnabled: settings.prTrackingEnabled,
	}
})
