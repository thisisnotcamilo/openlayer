import { OpenlayerDaemonApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import { createORPCClient, isDefinedError, onError, onSuccess, ORPCError } from '@orpc/client'
import { ClientRetryPlugin } from '@orpc/client/plugins'
import type { ContractRouterClient } from '@orpc/contract'
import { OpenAPILink } from '@orpc/openapi-client/fetch'

import {
	recordCredentialAccepted,
	recordCredentialForbidden,
	recordCredentialRejected,
} from '@/lib/credential-rejection'
import { BUILD_VERSION } from '@/lib/macros'
import { logger } from '@/logger'

import { getHttpStatus, shouldRetryORPCRequest } from './retry-policy'

const MAX_RETRIES = 5

export type ORPCClient = ContractRouterClient<typeof OpenlayerDaemonApiContract>

export function createDaemonORPCClient(apiOrigin: string, token: string): ORPCClient {
	const rpcBaseUrl = `${apiOrigin}/rpc/daemon/v1`
	const link = new OpenAPILink(OpenlayerDaemonApiContract, {
		url: rpcBaseUrl,
		headers: () => ({
			'x-daemon-authorization': token,
		}),
		interceptors: [
			onSuccess(recordCredentialAccepted),
			onError((error) => {
				const status = getHttpStatus(error)
				if (status === 401) recordCredentialRejected()
				if (error instanceof ORPCError && error.code === 'DAEMON_UPDATE_REQUIRED') {
					const { minimumVersion } = error.data as { minimumVersion: string }
					logger.error(
						{ daemonVersion: BUILD_VERSION, minimumVersion },
						`The API no longer serves daemon ${BUILD_VERSION}. Update the openlayer CLI on this host to ${minimumVersion} or later and restart the daemon.`,
					)
					return
				}
				if (!isDefinedError(error)) {
					logger.error(error, 'Unknown oRPC error')
					return
				}
				if (status === 403) recordCredentialForbidden(error)
				logger.error(error)
			}),
		],
		plugins: [
			new ClientRetryPlugin({
				default: {
					retry: () => MAX_RETRIES,
					shouldRetry: ({ error }) => {
						const status = getHttpStatus(error)
						if (status === 401 || status === 403) {
							const code =
								error != null && typeof error === 'object' && 'code' in error
									? (error as { code: string }).code
									: 'UNKNOWN'
							logger.warn({ err: error, status, code }, 'oRPC auth failure detected - will not retry')
						}
						return shouldRetryORPCRequest(error)
					},
					retryDelay: () => 2_000,
					onRetry: (options) => {
						const path = options.path.join('.')
						logger.info(
							{
								err: options.error,
								path,
								rpcBaseUrl,
								attempt: options.attemptIndex,
								maxRetries: MAX_RETRIES,
							},
							'Retrying oRPC request',
						)
						return (retryWasSuccessful) => {
							if (retryWasSuccessful)
								logger.info(
									{ path, rpcBaseUrl, attempt: options.attemptIndex },
									'Successfully retried oRPC request',
								)
							else {
								logger.error(
									{
										err: options.error,
										path,
										rpcBaseUrl,
										attempt: options.attemptIndex,
										maxRetries: MAX_RETRIES,
									},
									'oRPC retry attempt failed',
								)
								if (options.attemptIndex >= MAX_RETRIES && !isDefinedError(options.error)) {
									logger.error(options.error, { error_type: 'daemon_orpc_retry_exhausted', path })
								}
							}
						}
					},
				},
			}),
		],
	})

	return createORPCClient(link) as ORPCClient
}
