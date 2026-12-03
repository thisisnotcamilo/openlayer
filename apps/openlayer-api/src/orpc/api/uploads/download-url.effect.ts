import { rowsVisibleToUser } from '@openlayer/db/authz'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { and, eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { S3 } from '../../../effects/services/s3/s3.service'
import { effectOrpcBase } from '../../effect-base'

export const getDownloadUrlProcedure = effectOrpcBase.uploads.downloadUrl.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const s3 = yield* S3

	const { artifactId } = input
	const { userId } = context.auth

	const artifactRecord = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const [foundArtifact] = yield* tx.query(
					tx.client
						.select()
						.from(artifacts)
						.where(and(eq(artifacts.id, artifactId), rowsVisibleToUser(artifacts, { userId }))),
				)

				if (!foundArtifact) {
					return yield* Effect.fail(errors.NOT_FOUND())
				}

				if (foundArtifact.storage_type !== 's3' || !foundArtifact.s3_key) {
					return yield* Effect.fail(errors.BAD_REQUEST({ data: { message: 'Artifact is not stored in S3' } }))
				}

				return foundArtifact
			}),
		)
		.pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	const s3Key = artifactRecord.s3_key // gitleaks:allow
	if (!s3Key) {
		yield* Effect.logError(`Artifact ${artifactId} is missing S3 key!`)
		return yield* Effect.fail(errors.INTERNAL_SERVER_ERROR())
	}

	const downloadUrl = yield* s3
		.getPresignedDownloadUrl(s3Key)
		.pipe(Effect.mapError(() => errors.SERVICE_UNAVAILABLE({ data: { message: 'Failed to create download URL' } })))

	return { downloadUrl }
})
