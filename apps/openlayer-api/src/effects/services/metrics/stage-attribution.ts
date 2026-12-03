import { sql } from 'drizzle-orm'

import { decodeLegacyJsonb } from '../../../lib/legacy-jsonb'

// `rpi:todo` is omitted because no Skill call appends it, so it cannot appear on a session.
const RPI_STAGE_PROGRESSION = [
	'rpi:research-questions',
	'rpi:research',
	'rpi:design',
	'rpi:design-prd',
	'rpi:design-tdd',
	'rpi:structure',
	'rpi:plan',
	'rpi:worktree-setup',
	'rpi:implementation',
	'rpi:describe-pr',
	'rpi:review',
] as const

/**
 * Expects the sessions table to be aliased `s` in the enclosing query.
 *
 * `jsonb_array_elements` on a scalar is an ERROR, so the CASE swaps any non-array `labels` left after decoding for '[]'.
 * `NULLS LAST` is load-bearing: Postgres DESC defaults to NULLS FIRST, which would let an unknown legacy label beat every known one.
 */
export function mostProgressedStageSql() {
	const progression = sql.join(
		RPI_STAGE_PROGRESSION.map((name) => sql`${name}`),
		sql`, `,
	)
	const labels = decodeLegacyJsonb(sql.raw('s.labels'))
	return sql`(
		SELECT l->>'name'
		FROM jsonb_array_elements(
			CASE WHEN jsonb_typeof(${labels}) = 'array' THEN ${labels} ELSE '[]'::jsonb END
		) l
		WHERE l->>'name' LIKE 'rpi:%'
		ORDER BY array_position(ARRAY[${progression}]::text[], l->>'name') DESC NULLS LAST
		LIMIT 1
	)`
}
