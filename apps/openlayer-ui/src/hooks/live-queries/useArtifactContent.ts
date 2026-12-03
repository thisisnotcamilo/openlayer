import { eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'

// S3-stored artifacts render from metadata alone, so fall back to the metadata collection
// while the full collection has not synced the record.
export function useArtifactContent(artifactId: string | null) {
	const { artifactsCollection, artifactsMetadataCollection } = useSync()

	const { data, isLoading } = useLiveQuery(
		(q) =>
			artifactId
				? q.from({ artifacts: artifactsCollection }).where(({ artifacts }) => eq(artifacts.id, artifactId))
				: undefined,
		[artifactsCollection, artifactId],
	)

	const { data: metaData } = useLiveQuery(
		(q) =>
			artifactId && !data?.[0]
				? q
						.from({ artifacts: artifactsMetadataCollection })
						.where(({ artifacts }) => eq(artifacts.id, artifactId))
				: undefined,
		[artifactsMetadataCollection, artifactId, data],
	)

	const artifact = data?.[0] ?? (metaData?.[0] ? { ...metaData[0], content: '' } : null)

	return {
		artifact,
		isLoading,
	}
}
