import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { tasks } from '@openlayer/db/tables/tasks'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { describe, expect, it } from 'vitest'

import { resetElectricTestDatabase } from '../src/electric-test-context'
import { formatPostgresDatabaseUrl, getExternalTestServicesConfig } from '../src/external-test-services'
import { migrationsFolder } from '../src/postgres'

describe('resetElectricTestDatabase', () => {
	it('truncates app tables and restores the default instance settings row', async () => {
		const config = getExternalTestServicesConfig()
		const client = postgres(formatPostgresDatabaseUrl(config, 'electric'), { max: 1 })
		const db = drizzle(client)

		try {
			await db.execute('CREATE SCHEMA IF NOT EXISTS "drizzle";')
			await migrate(db, { migrationsFolder })

			await resetElectricTestDatabase(db)

			const [_task] = await db
				.insert(tasks)
				.values({
					resource_owner_user_id: 'user_owner',
					created_by: 'user_owner',
					default_working_directory: '/tmp/reset-test',
					setup_status: 'completed',
					slug: 'reset-electric-test-task',
					name: 'Reset Electric Test Task',
				})
				.returning()

			await db.update(organizationSettings).set({ default_task_share_level: 'edit' })

			await resetElectricTestDatabase(db)

			const settingsAfterReset = await db.select().from(organizationSettings)
			const tasksAfterReset = await db.select().from(tasks)

			expect(settingsAfterReset).toHaveLength(1)
			expect(settingsAfterReset[0]?.default_task_share_level).toBe('read')
			expect(tasksAfterReset).toHaveLength(0)
		} finally {
			await client.end({ timeout: 1 })
		}
	})
})
