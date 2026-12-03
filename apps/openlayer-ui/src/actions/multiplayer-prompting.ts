import type { OpenlayerApiInputs } from '@openlayer/openlayer-api-contract/contract-router'

import type { ConfirmTxFn } from '@/components/providers/SyncProvider'
import type { OpenlayerApiClient } from '@/orpc/client'

export type UpdateMultiplayerPromptingParams = OpenlayerApiInputs['sessions']['multiplayerPrompting']['update']

export function createMultiplayerPromptingActions(
	api: Pick<OpenlayerApiClient, 'sessions'>,
	sessionsConfirmTx: ConfirmTxFn,
) {
	const update = async (params: UpdateMultiplayerPromptingParams) => {
		const response = await api.sessions.multiplayerPrompting.update(params)
		await sessionsConfirmTx(response.transactionId)
		return response
	}

	return { update }
}
