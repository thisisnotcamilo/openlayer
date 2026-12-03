import type { useOpenlayerApi } from '@/orpc/client'

type QueryClient = ReturnType<typeof useOpenlayerApi>['queryClient']

/** The API signs download URLs for 15 minutes, so a cached URL goes stale well before it expires. */
export const DOWNLOAD_URL_STALE_TIME_MS = 10 * 60 * 1000

export function artifactDownloadUrlQueryOptions(
	api: QueryClient,
	artifact: { id: string; last_updated_at: bigint } | null | undefined,
) {
	const options = api.uploads.downloadUrl.queryOptions({ input: { artifactId: artifact?.id ?? '' } })
	return {
		...options,
		queryKey: [...options.queryKey, artifact?.last_updated_at.toString()],
	}
}
