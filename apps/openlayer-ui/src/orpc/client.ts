import { useAuth } from '@openlayer/auth-client/react'
import { OpenlayerApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import { ORPCError, createORPCClient } from '@orpc/client'
import type { ContractRouterClient } from '@orpc/contract'
import type { JsonifiedClient } from '@orpc/openapi-client'
import { OpenAPILink } from '@orpc/openapi-client/fetch'
import { createTanstackQueryUtils } from '@orpc/tanstack-query'
import { useMemo } from 'react'
import { toast } from 'sonner'

import { activeServer } from '@/lib/active-server'
import { logger } from '@/lib/logger'

export type OpenlayerApiClient = JsonifiedClient<ContractRouterClient<typeof OpenlayerApiContract>>

export const openlayerApiOrigin = activeServer().apiOrigin

function getDefinedErrorDataMessage(error: { data?: unknown; message?: string }): string | undefined {
	if (!error.data || typeof error.data !== 'object') return undefined
	const message = (error.data as { message?: unknown }).message
	if (typeof message !== 'string' || message.trim().length === 0) return undefined
	if (message === error.message) return undefined
	return message
}

interface OpenlayerApiErrorOptions {
	context?: { silent?: boolean }
}

export function handleOpenlayerApiError(
	error: ORPCError<string, unknown>,
	options: OpenlayerApiErrorOptions | undefined,
): void {
	if (options?.context?.silent) return

	logger.error(`openlayer API oRPC Client Error:`, error)
	const dataMessage = getDefinedErrorDataMessage(error)

	switch (error.code) {
		case 'UNAUTHORIZED':
			// A 401 also answers requests sent before sign-in finishes. The auth provider turns a 401 into signed out, and AuthEnforcer then sends the user to sign-in.
			break

		case 'TASK_SLUG_CONFLICT':
		case 'TASK_LAUNCH_CONFLICT':
			// Only the task composers call tasks.create and tasks.launchDraft, and they show these messages themselves.
			break

		case 'ALREADY_A_MEMBER':
		case 'ALREADY_INVITED':
		case 'SETUP_LINK_UNAVAILABLE':
			// Only the invite dialog calls invitations.create and reissueSetupLink, and it shows these messages itself.
			break

		case 'FORBIDDEN':
			toast.error("You don't have permission to perform this action.", {
				description: dataMessage,
			})
			break

		case 'INPUT_VALIDATION_FAILED': {
			logger.error(error, { error_type: 'validation_error', validation_errors: error.data })
			const validationMessage = error.message || 'Check your input and try again.'
			toast.error(`Validation error: ${validationMessage}`)
			break
		}

		case 'NETWORK_ERROR':
			toast.error('Could not reach openlayer. Check your connection and retry.')
			break

		case 'SERVER_ERROR':
		case 'INTERNAL_SERVER_ERROR':
			toast.error('Could not reach openlayer. Try again in a moment.')
			break

		default:
			if (!['NETWORK_ERROR', 'FORBIDDEN', 'UNAUTHORIZED'].includes(error.code)) {
				logger.error(error, {
					error_type: 'unexpected_api_error',
					error_code: error.code,
					error_data: error.data,
				})
			}
			toast.error(error.message || 'Could not complete the request. Try again.', {
				description: dataMessage,
			})
	}
}

interface OpenlayerApiInterceptorOptions extends OpenlayerApiErrorOptions {
	next: () => Promise<unknown>
}

function createOpenlayerApiErrorInterceptor(): (options: OpenlayerApiInterceptorOptions) => Promise<unknown> {
	return async (options) => {
		try {
			return await options.next()
		} catch (error) {
			if (options.context?.silent || !(error instanceof ORPCError) || !error.defined) throw error
			handleOpenlayerApiError(error, options)
			throw error
		}
	}
}

export function useOpenlayerApi() {
	const { authorizedFetch, user } = useAuth()

	const { client, queryClient } = useMemo(() => {
		const link = new OpenAPILink(OpenlayerApiContract, {
			url: `${openlayerApiOrigin}/rpc/api/v1`,
			fetch: authorizedFetch,
			interceptors: [createOpenlayerApiErrorInterceptor()],
		})

		const client: JsonifiedClient<ContractRouterClient<typeof OpenlayerApiContract>> = createORPCClient(link)

		const queryClient = createTanstackQueryUtils(client)

		return { client, queryClient }
	}, [authorizedFetch, user?.id])

	const authScope = { userId: user?.id ?? null }

	return { client, queryClient, authScope }
}
