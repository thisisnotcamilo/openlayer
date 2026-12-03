import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { Effect } from 'effect'

import { requireInstanceSettingsRow } from '../../../db/organization-settings'
import type { AppRuntime } from '../../app-runtime'
import { PostgresDb } from '../postgres/postgres-db.service'

type MetricsViewer = {
	isAdmin: boolean
}

export function isInMetricsAudience({
	isAdmin,
	visibleToAllMembers,
}: {
	isAdmin: boolean
	visibleToAllMembers: boolean
}): boolean {
	return isAdmin || visibleToAllMembers
}

// Reads the primary because replica lag would keep the page open after an admin closes it.
// Fails closed: on error, refusing members is safe while opening would expose per-person spend.
const organizationSharesMetricsWithMembers = ({ isAdmin }: MetricsViewer) =>
	Effect.gen(function* () {
		if (isAdmin) return true

		const postgres = yield* PostgresDb
		const settings = requireInstanceSettingsRow(
			yield* postgres.query(
				postgres.client
					.select({ visibleToAllMembers: organizationSettings.advanced_metrics_visible_to_all_members })
					.from(organizationSettings),
			),
		)

		return isInMetricsAudience({ isAdmin, visibleToAllMembers: settings.visibleToAllMembers })
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.logWarning('Advanced Metrics audience check failed closed', cause).pipe(
				Effect.annotateLogs({ error_type: 'metrics_audience_failure', cause }),
				Effect.as(false),
			),
		),
		Effect.withSpan('metrics.shares_with_members'),
	)

export function sharesMetricsWithMembers(runtime: AppRuntime, viewer: MetricsViewer): Promise<boolean> {
	return runtime.runPromise(organizationSharesMetricsWithMembers(viewer))
}
