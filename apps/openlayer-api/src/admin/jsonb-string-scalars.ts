// Older Drizzle releases stored jsonb objects and arrays as JSON-encoded string scalars, so readers
// decode them through `decodeLegacyJsonb` and `decodeLegacyJsonbString`. This command rewrites those
// rows to real jsonb; once it has run everywhere, both decoders can go.
import * as schema from '@openlayer/db/schema'
import { getTableColumns, getTableName, isTable, sql } from 'drizzle-orm'
import { Effect } from 'effect'

import { PostgresDb } from '../effects/services/postgres/postgres-db.service'
import { decodeLegacyJsonb, isLegacyJsonbString } from '../lib/legacy-jsonb'
import { OperatorCommandError } from './operator-commands'

// Small batches keep each UPDATE's row locks and the Electric change burst short on large tables.
const BATCH_SIZE = 1000

export interface JsonbColumn {
	readonly table: string
	readonly column: string
}

function jsonbColumns(): ReadonlyArray<JsonbColumn> {
	const found: JsonbColumn[] = []
	for (const table of Object.values(schema)) {
		if (!isTable(table)) continue
		for (const column of Object.values(getTableColumns(table)))
			if (column.getSQLType() === 'jsonb') found.push({ table: getTableName(table), column: column.name })
	}
	return found.sort((a, b) => `${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`))
}

const countLegacyRows = ({ table, column }: JsonbColumn) =>
	Effect.gen(function* () {
		const postgres = yield* PostgresDb
		const value = sql.identifier(column)
		const [row] = yield* postgres.run(() =>
			postgres.client.execute<{ legacy: number; strings: number }>(
				sql`select count(*) filter (where ${isLegacyJsonbString(value)})::int as legacy,
					count(*) filter (where jsonb_typeof(${value}) = 'string')::int as strings
					from ${sql.identifier(table)}`,
			),
		)
		return { legacy: row?.legacy ?? 0, genuineStrings: (row?.strings ?? 0) - (row?.legacy ?? 0) }
	})

const decodeBatch = ({ table, column }: JsonbColumn) =>
	Effect.gen(function* () {
		const postgres = yield* PostgresDb
		const value = sql.identifier(column)
		const from = sql.identifier(table)
		const rows = yield* postgres.run(() =>
			postgres.client.execute(
				sql`update ${from} set ${value} = ${decodeLegacyJsonb(value)}
					where ctid in (select ctid from ${from} where ${isLegacyJsonbString(value)} limit ${BATCH_SIZE})
					returning 1`,
			),
		)
		return rows.length
	})

export const backfillJsonbStringScalars = (input: { readonly dryRun: boolean }) =>
	Effect.gen(function* () {
		const columns = jsonbColumns()
		const plan = yield* Effect.forEach(columns, (column) =>
			countLegacyRows(column).pipe(Effect.map((counts) => ({ ...column, ...counts }))),
		)
		const total = plan.reduce((sum, { legacy }) => sum + legacy, 0)
		const lines = plan
			.filter(({ legacy, genuineStrings }) => legacy > 0 || genuineStrings > 0)
			.map(
				({ table, column, legacy, genuineStrings }) =>
					`${table}.${column}: ${legacy} string-encoded rows to decode, ${genuineStrings} plain string rows left as they are`,
			)
		lines.unshift(`Plan: ${total} string-encoded rows across ${columns.length} jsonb columns.`)
		if (total === 0) return [...lines, 'Nothing to do: no string-encoded jsonb object or array is left.']
		if (input.dryRun) return lines

		for (const { table, column, legacy } of plan) {
			if (legacy === 0) continue
			let decoded = 0
			let batch: number
			do {
				batch = yield* decodeBatch({ table, column })
				decoded += batch
			} while (batch > 0)
			lines.push(`${table}.${column}: decoded ${decoded} rows`)
		}

		const left = (yield* Effect.forEach(columns, (column) =>
			countLegacyRows(column).pipe(Effect.map(({ legacy }) => ({ ...column, legacy }))),
		)).filter(({ legacy }) => legacy > 0)
		if (left.length > 0)
			return yield* new OperatorCommandError({
				message: `The self-check found string-encoded rows left: ${left.map(({ table, column, legacy }) => `${table}.${column} (${legacy})`).join(', ')}. Rerun the command.`,
			})
		return [...lines, 'Self-check: no string-encoded jsonb object or array is left.']
	})
