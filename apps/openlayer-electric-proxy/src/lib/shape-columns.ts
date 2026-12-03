import { sessionHostColumns } from '@openlayer/db/authz'
import { agentSlashCommands } from '@openlayer/db/tables/agent-slash-commands'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import type { PgTable } from 'drizzle-orm/pg-core'
import { QueryBuilder } from 'drizzle-orm/pg-core'

function buildColumnsExcluding(table: PgTable, tableLabel: string, excluded: string[]): string {
	const queryBuilder = new QueryBuilder()
	const { sql: query } = queryBuilder.select().from(table).toSQL()
	const match = query.match(/^SELECT\s+(.+)\s+FROM\s+/i)
	if (!match?.[1]) {
		throw new Error(`Unable to derive ${tableLabel} columns`)
	}
	return match[1]
		.split(',')
		.map((column) => column.trim())
		.filter((column) => !excluded.includes(column))
		.join(',')
}

export function buildArtifactMetadataColumns(): string {
	return buildColumnsExcluding(artifacts, 'artifact metadata', ['"content"'])
}

export function buildOnlineHostsColumns(): string {
	return buildColumnsExcluding(onlineHosts, 'online hosts', [])
}

export function buildSessionHostColumns(): string {
	return Object.values(sessionHostColumns)
		.map((column) => `"${column.name}"`)
		.join(',')
}

export function buildAgentSlashCommandsColumns(): string {
	return buildColumnsExcluding(agentSlashCommands, 'host agent commands', [])
}
