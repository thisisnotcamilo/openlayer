import { authorizedFetch, type SessionStore } from '@openlayer/auth-client'
import { OpenlayerApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import { createORPCClient, ORPCError } from '@orpc/client'
import { ClientRetryPlugin } from '@orpc/client/plugins'
import type { ContractRouterClient } from '@orpc/contract'
import { OpenAPILink, type OpenAPILinkOptions } from '@orpc/openapi-client/fetch'

export type ApiORPCClient = ContractRouterClient<typeof OpenlayerApiContract>

const API_RETRY_COUNT = 3

function isTransientApiError(error: unknown): boolean {
	if (error != null && typeof error === 'object' && 'status' in error) {
		const status = (error as { status: unknown }).status
		if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) return false
	}
	return true
}

function createApiLink(
	apiOrigin: string,
	options: Pick<OpenAPILinkOptions<Record<never, never>>, 'fetch' | 'interceptors'> = {},
) {
	return new OpenAPILink(OpenlayerApiContract, {
		url: `${apiOrigin}/rpc/api/v1`,
		...options,
		plugins: [
			new ClientRetryPlugin({
				default: {
					retry: () => API_RETRY_COUNT,
					shouldRetry: ({ error }) => isTransientApiError(error),
					retryDelay: ({ attemptIndex }) => 250 * 2 ** attemptIndex,
				},
			}),
		],
	})
}

export function createSessionApiORPCClient(
	apiOrigin: string,
	store: SessionStore,
	signedOutMessage: string,
): ApiORPCClient {
	return createORPCClient(
		createApiLink(apiOrigin, {
			fetch: authorizedFetch(store),
			interceptors: [
				async (options) => {
					try {
						return await options.next()
					} catch (error) {
						if (!(error instanceof ORPCError) || error.status !== 401) throw error
						throw new ORPCError('UNAUTHORIZED', { status: 401, message: signedOutMessage, cause: error })
					}
				},
			],
		}),
	) as ApiORPCClient
}

export function createUnauthenticatedApiORPCClient(apiOrigin: string): ApiORPCClient {
	return createORPCClient(createApiLink(apiOrigin)) as ApiORPCClient
}
