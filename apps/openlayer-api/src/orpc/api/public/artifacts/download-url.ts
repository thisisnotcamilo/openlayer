import { effectivePublicPermission } from '@openlayer/db/artifact-public-permission'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { and, eq, sql } from 'drizzle-orm'

import { logger } from '../../../../logger'
import { apiBasePublic } from '../../../base'

export const sharedArtifactDownloadUrlProcedure = apiBasePublic.public.artifacts.downloadUrl.handler(
	async ({ context, input, errors }) => {
		const { db, s3 } = context.services

		const [row] = await db
			.select({
				storage_type: artifacts.storage_type,
				s3_key: artifacts.s3_key,
				share_enabled: artifacts.share_enabled,
				public_permission: artifacts.public_permission,
				public_links_allowed: organizationSettings.enable_creating_publicly_shareable_links,
			})
			.from(artifacts)
			.innerJoin(organizationSettings, sql`true`)
			.where(and(eq(artifacts.id, input.artifactId), eq(artifacts.share_key, input.shareKey)))
			.limit(1)

		if (!row || effectivePublicPermission(row, { publicLinksAllowed: row.public_links_allowed }) === 'off') {
			throw errors.NOT_FOUND()
		}

		if (row.storage_type !== 's3' || !row.s3_key) {
			throw errors.BAD_REQUEST({ data: { message: 'Artifact is not stored in S3' } })
		}

		try {
			const downloadUrl = await s3.getPresignedDownloadUrl(row.s3_key)
			return { downloadUrl }
		} catch (error) {
			logger.error({ err: error, artifactId: input.artifactId }, 'Failed to create shared artifact download URL')
			throw errors.SERVICE_UNAVAILABLE()
		}
	},
)
