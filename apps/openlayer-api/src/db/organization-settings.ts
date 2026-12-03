import { organizationSettings, type DefaultTaskShareLevel } from '@openlayer/db/tables/organization-settings'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'

/** The migrations insert the one instance settings row, so its absence is a broken install, not a state to default. */
export function requireInstanceSettingsRow<Row>(rows: ReadonlyArray<Row>): Row {
	const [row] = rows
	if (!row) throw new Error('The instance settings row is missing; the migrations insert it')
	return row
}

export async function resolveOrgDefaultTaskShareLevel(
	db: PgDatabase<PostgresJsQueryResultHKT>,
): Promise<DefaultTaskShareLevel> {
	const rows = await db
		.select({ defaultTaskShareLevel: organizationSettings.default_task_share_level })
		.from(organizationSettings)
	return requireInstanceSettingsRow(rows).defaultTaskShareLevel
}
