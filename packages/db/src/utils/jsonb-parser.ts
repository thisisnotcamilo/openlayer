import z from 'zod/v4'

/**
 * Older Drizzle releases stored jsonb objects and arrays as JSON-encoded string scalars. Returns the
 * decoded object or array for such a value and every other value unchanged, so a genuine string
 * scalar survives. Delete once the `backfill-jsonb-string-scalars` operator command has run.
 */
export function decodeLegacyJsonbString(value: unknown): unknown {
	if (typeof value !== 'string') return value
	try {
		const parsed: unknown = JSON.parse(value)
		return parsed !== null && typeof parsed === 'object' ? parsed : value
	} catch {
		return value
	}
}

/** Applies `decodeLegacyJsonbString` before the column's Zod schema. */
export const jsonbParser = <T extends z.ZodTypeAny>(schema: T) => z.preprocess(decodeLegacyJsonbString, schema)
