import { effectivePublicPermission, type ArtifactPublicPermission } from '@openlayer/db/artifact-public-permission'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import type { SharedArtifactResolution } from '@openlayer/openlayer-api-contract/api/public/artifacts/resolve'
import { eq, sql } from 'drizzle-orm'
import * as Effect from 'effect/Effect'

import type { AuthContext } from '../../auth/context'
import { maybeGetTaskWithAuthCheck } from '../../db/task-auth'
import { PostgresDb } from '../services/postgres/postgres-db.service'

type ResolveSharedArtifactAccessInput = {
	artifactId: string
	shareKey?: string
	viewer: AuthContext | null
}

function capabilityResolution(
	artifact:
		| {
				shareKey: string | null
				shareEnabled: boolean
				publicPermission: ArtifactPublicPermission
				publicLinksAllowed: boolean
		  }
		| undefined,
	shareKey: string | undefined,
): SharedArtifactResolution | null {
	if (!artifact || !shareKey || artifact.shareKey !== shareKey) return null
	const permission = effectivePublicPermission(
		{ share_enabled: artifact.shareEnabled, public_permission: artifact.publicPermission },
		{ publicLinksAllowed: artifact.publicLinksAllowed },
	)
	return permission === 'off' ? null : { kind: 'public', permission }
}

export const resolveSharedArtifactAccess = Effect.fn('shared_artifacts.resolve_access')(function* (
	input: ResolveSharedArtifactAccessInput,
) {
	const db = yield* PostgresDb

	const rows = yield* db.query(
		db.client
			.select({
				id: artifacts.id,
				taskId: artifacts.task_id,
				shareKey: artifacts.share_key,
				shareEnabled: artifacts.share_enabled,
				publicPermission: artifacts.public_permission,
				publicLinksAllowed: organizationSettings.enable_creating_publicly_shareable_links,
			})
			.from(artifacts)
			.innerJoin(organizationSettings, sql`true`)
			.where(eq(artifacts.id, input.artifactId))
			.limit(1),
	)
	const artifact = rows[0]
	if (!artifact) return { kind: 'unavailable' } as const

	const publicResult = capabilityResolution(artifact, input.shareKey)
	const viewer = input.viewer
	const taskId = artifact.taskId
	if (!viewer?.userId || !taskId) return publicResult ?? ({ kind: 'unavailable' } as const)

	const task = yield* db.run(() => maybeGetTaskWithAuthCheck(db.client, taskId, viewer.userId))
	if (task) return { kind: 'authenticated', taskId, artifactId: artifact.id } as const

	if (publicResult) return publicResult
	return { kind: 'unavailable' } as const
})
