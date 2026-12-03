import type { HtmlArtifactFrame } from '@openlayer/ui/components/artifact-viewer'
import { isHtmlFile } from '@openlayer/ui/lib/file-types'
import { resolveArtifactSubpath, rewriteRelativeAssets } from '@openlayer/ui/lib/html-artifact-assets'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { invoke } from '@tauri-apps/api/core'
import type { Key } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import {
	artifactDownloadUrlQueryOptions,
	DOWNLOAD_URL_STALE_TIME_MS,
} from '@/hooks/live-queries/artifact-download-url-query'
import { isTauri } from '@/lib/utils'
import { useOpenlayerApi } from '@/orpc/client'

interface HtmlArtifactDocumentParams {
	artifactId?: string | null
	fileName?: string
	imageUrl?: string | null
	storageType?: string
	iframeRenderKey?: Key
}

// Every S3 artifact is served from its own presigned URL, so a relative
// <link>/<script>/<img> inside an HTML artifact 403s unless it is rewritten
// to the sibling artifact's presigned URL first.
export function useHtmlArtifactDocument({
	artifactId,
	fileName,
	imageUrl,
	storageType,
	iframeRenderKey,
}: HtmlArtifactDocumentParams): string | null {
	const { artifactsMetadataCollection } = useSync()
	const { queryClient: api } = useOpenlayerApi()
	const tanstackQueryClient = useQueryClient()

	const enabled = Boolean(artifactId && imageUrl && storageType === 's3' && isHtmlFile(fileName ?? ''))

	const { data } = useQuery({
		queryKey: ['html-artifact-document', artifactId, imageUrl, iframeRenderKey?.toString() ?? null],
		enabled,
		staleTime: Infinity,
		retry: false,
		queryFn: async (): Promise<string | null> => {
			if (!artifactId || !imageUrl) return null
			const source = artifactsMetadataCollection.get(artifactId)
			if (!source?.task_id) return null

			const response = await fetch(imageUrl)
			if (!response.ok) return null
			const html = await response.text()

			const { html: rewritten, rewrittenCount } = await rewriteRelativeAssets(html, async (reference) => {
				const siblingFileName = resolveArtifactSubpath(source.file_name, reference)
				if (!siblingFileName) return null
				const sibling = artifactsMetadataCollection.toArray.find(
					(artifact) =>
						artifact.task_id === source.task_id &&
						artifact.file_name === siblingFileName &&
						!artifact.is_deleted &&
						artifact.storage_type === 's3',
				)
				if (!sibling) return null
				const { downloadUrl } = await tanstackQueryClient.fetchQuery({
					...artifactDownloadUrlQueryOptions(api, sibling),
					staleTime: DOWNLOAD_URL_STALE_TIME_MS,
					retry: false,
				})
				return downloadUrl
			})

			return rewrittenCount > 0 ? rewritten : null
		},
	})

	return enabled ? (data ?? null) : null
}

/**
 * A srcdoc frame on the desktop app inherits the app's CSP, which refuses the page's inline and
 * CDN scripts, so there the page is served from its own scheme with its own policy.
 */
export function useHtmlArtifactFrame(html: string | null | undefined): HtmlArtifactFrame | null {
	const desktop = Boolean(html) && isTauri()
	const { data, isError } = useQuery({
		queryKey: ['artifact-frame-url', html],
		enabled: desktop,
		// The native page store is bounded, so each mount re-registers the page it shows.
		refetchOnMount: 'always',
		retry: false,
		queryFn: () => invoke<string>('artifact_frame_url', { html }),
	})
	if (!html) return null
	if (!desktop) return { kind: 'srcdoc', html }
	if (isError) return { kind: 'failed' }
	return data ? { kind: 'url', url: data } : { kind: 'pending' }
}
