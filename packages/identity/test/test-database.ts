import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
	verifyExternalTestServices,
} from '@openlayer/test-fixtures/external-test-services'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

const migrationsFolder = join(import.meta.dirname, '../../db/drizzle')

export interface IdentityTestDatabase {
	readonly db: PostgresJsDatabase
	/** A second, independent connection pool to the same database, for concurrency tests. */
	readonly connect: () => PostgresJsDatabase
	readonly cleanup: () => Promise<void>
}

/** A fresh, migrated database per test file. */
export async function createIdentityTestDatabase(): Promise<IdentityTestDatabase> {
	const config = getExternalTestServicesConfig()
	await verifyExternalTestServices(config)
	const name = `identity_${randomUUID().replaceAll('-', '').slice(0, 12)}`
	const admin = postgres(config.postgresAdminUrl, { max: 1, onnotice: () => {} })
	await admin.unsafe(`CREATE DATABASE "${name}"`)
	const url = formatPostgresDatabaseUrl(config, name)
	const clients: Array<postgres.Sql> = []
	const connect = () => {
		const client = postgres(url, { max: 5, onnotice: () => {} })
		clients.push(client)
		return drizzle(client)
	}
	const db = connect()
	await db.execute('CREATE SCHEMA IF NOT EXISTS "drizzle"')
	await migrate(db, { migrationsFolder })
	return {
		db,
		connect,
		cleanup: async () => {
			await Promise.all(clients.map((client) => client.end({ timeout: 5 })))
			await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
			await admin.end({ timeout: 5 })
		},
	}
}
