import { daemonArtifactsVisibleTo } from '@openlayer/db/authz'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { and, eq } from 'drizzle-orm'

import { logger } from '../../../logger'
import { daemonBase } from '../../base'

export const getDaemonDownloadUrlProcedure = daemonBase.artifacts.downloadUrl.handler(
	async ({ input, context, errors }) => {
		const { artifactId } = input
		const { db, s3 } = context.services

		return await db.transaction(async (tx) => {
			const [artifact] = await tx
				.select({
					id: artifacts.id,
					storage_type: artifacts.storage_type,
					s3_key: artifacts.s3_key,
				})
				.from(artifacts)
				.where(and(eq(artifacts.id, artifactId), daemonArtifactsVisibleTo(context.auth)))
				.limit(1)

			if (!artifact) throw errors.NOT_FOUND()

			if (artifact.storage_type !== 's3' || !artifact.s3_key) {
				throw errors.BAD_REQUEST({ data: { message: 'Artifact is not stored in S3' } })
			}

			const downloadUrl = await s3.getPresignedDownloadUrl(artifact.s3_key)
			logger.info({ artifactId: input.artifactId, s3Key: artifact.s3_key }, 'Presigned download URL generated')
			return { downloadUrl }
		})
	},
)
