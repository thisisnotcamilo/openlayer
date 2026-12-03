import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

const migrationsFolder = process.argv[2]
const databaseUrl = process.env.DATABASE_URL
if (!migrationsFolder || !databaseUrl) {
	console.error('usage: DATABASE_URL=... bun index.js <migrations-folder>')
	process.exit(2)
}

const client = postgres(databaseUrl, { max: 1, onnotice: () => {} })
try {
	console.log(`Applying migrations from ${migrationsFolder}`)
	await migrate(drizzle(client), { migrationsFolder })
	console.log('Migrations applied')
} catch (error) {
	console.error('Could not apply migrations', error)
	process.exitCode = 1
} finally {
	await client.end({ timeout: 5 })
}
