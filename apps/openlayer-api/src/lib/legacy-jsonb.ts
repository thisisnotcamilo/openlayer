import { type SQLWrapper, sql } from 'drizzle-orm'

/**
 * SQL twin of `decodeLegacyJsonbString` in `@openlayer/db/utils/jsonb-parser`: older Drizzle releases
 * stored jsonb objects and arrays as JSON-encoded string scalars. Delete both once the
 * `backfill-jsonb-string-scalars` operator command has run.
 */
export const isLegacyJsonbString = (value: SQLWrapper) =>
	sql`(jsonb_typeof(${value}) = 'string' and ((${value} #>> '{}') is json object or (${value} #>> '{}') is json array))`

export const decodeLegacyJsonb = (value: SQLWrapper) =>
	sql`(case when ${isLegacyJsonbString(value)} then (${value} #>> '{}')::jsonb else ${value} end)`
