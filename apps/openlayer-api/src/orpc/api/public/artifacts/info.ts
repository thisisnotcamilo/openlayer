import { rowsVisibleToUser } from '@openlayer/db/authz'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { and, eq } from 'drizzle-orm'

import { apiBasePublic } from '../../../base'

export const artifactInfoProcedure = apiBasePublic.public.artifacts.info.handler(async ({ context, input, errors }) => {
	// A visitor learns nothing, and a member learns only about artifacts they can read.
	if (!context.auth) throw errors.NOT_FOUND()
	const [row] = await context.services.db
		.select({ id: artifacts.id })
		.from(artifacts)
		.where(and(eq(artifacts.id, input.artifactId), rowsVisibleToUser(artifacts, { userId: context.auth.userId })))
		.limit(1)
	if (!row) throw errors.NOT_FOUND()
	return { exists: true, accessible: true }
})
