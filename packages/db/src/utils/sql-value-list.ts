import { type SQL, sql } from 'drizzle-orm'

/** A constant value list for a CHECK constraint, so the constraint and the TypeScript union share one source. */
export function sqlValueList(values: ReadonlyArray<string>): SQL {
	return sql.raw(values.map((value) => `'${value.replaceAll("'", "''")}'`).join(', '))
}
