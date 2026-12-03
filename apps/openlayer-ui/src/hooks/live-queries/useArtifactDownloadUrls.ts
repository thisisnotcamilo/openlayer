import { eq, useLiveQuery } from '@tanstack/react-db'
import { useQueries } from '@tanstack/react-query'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { artifactDownloadUrlQueryOptions } from '@/hooks/live-queries/artifact-download-url-query'
import { useOpenlayerApi } from '@/orpc/client'

// Call from an always-mounted route component so the cache is warm before previews render.
export function useArtifactDownloadUrls(taskId: string | null | undefined) {
	const { artifactsMetadataCollection } = useSync()
	const { queryClient: api } = useOpenlayerApi()

	const { data: artifacts } = useLiveQuery(
		(q) =>
			taskId
				? q
						.from({ artifacts: artifactsMetadataCollection })
						.where(({ artifacts }) => eq(artifacts.task_id, taskId))
						.select(({ artifacts }) => ({
							id: artifacts.id,
							storage_type: artifacts.storage_type,
							last_updated_at: artifacts.last_updated_at,
						}))
				: undefined,
		[artifactsMetadataCollection, taskId],
	)

	const s3Artifacts = useMemo(
		() => (artifacts ?? []).filter((artifact) => artifact.storage_type === 's3'),
		[artifacts],
	)

	useQueries({
		queries: s3Artifacts.map((artifact) => ({
			...artifactDownloadUrlQueryOptions(api, artifact),
			staleTime: 4 * 60 * 60 * 1000, // presigned URLs stay valid for 7 days
			retry: false,
		})),
	})
}
