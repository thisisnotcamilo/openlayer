import { OpenlayerApiContract, type OpenlayerApiOutputs } from '@openlayer/openlayer-api-contract/contract-router'
import { createORPCClient } from '@orpc/client'
import type { ContractRouterClient } from '@orpc/contract'
import type { JsonifiedClient } from '@orpc/openapi-client'
import { OpenAPILink } from '@orpc/openapi-client/fetch'

export type AuthApi = JsonifiedClient<ContractRouterClient<typeof OpenlayerApiContract>>
export type Me = OpenlayerApiOutputs['auth']['session']['me']
export type LoginResult = OpenlayerApiOutputs['auth']['login']['complete']

/**
 * fetch's call signature. `typeof fetch` would also demand the extras a runtime adds to its global,
 * such as Bun's `preconnect`, which no wrapper of fetch has.
 */
export type Transport = (input: Request | string | URL, init?: RequestInit) => Promise<Response>

export function createAuthApi(apiUrl: string, transport: Transport): AuthApi {
	return createORPCClient(new OpenAPILink(OpenlayerApiContract, { url: `${apiUrl}/rpc/api/v1`, fetch: transport }))
}
