import { taskWorkspaceSetupForHostSelectSchema } from '@openlayer/db/tables/task-workspace-setup-for-host'
import type { OpenlayerApiInputs } from '@openlayer/openlayer-api-contract/contract-router'
import { createOptimisticAction } from '@tanstack/react-db'
import type z from 'zod/v4'

import type { ConfirmTxFn } from '@/components/providers/SyncProvider'
import type { OpenlayerApiClient } from '@/orpc/client'

type RetryInput = OpenlayerApiInputs['workspaceSetup']['retryStep']
type SkipInput = OpenlayerApiInputs['workspaceSetup']['skipStep']
type UpdateRepositoryDirectoryInput = OpenlayerApiInputs['workspaceSetup']['updateRepositoryDirectory']
type WorkspaceSetupRow = z.output<typeof taskWorkspaceSetupForHostSelectSchema>

export interface WorkspaceSetupCollectionForActions {
	update: (key: string, callback: (draft: WorkspaceSetupRow) => void) => unknown
}

type WorkspaceSetupApi = Pick<
	OpenlayerApiClient['workspaceSetup'],
	'retryStep' | 'skipStep' | 'updateRepositoryDirectory'
>

export function createWorkspaceSetupActions(
	collection: WorkspaceSetupCollectionForActions,
	api: WorkspaceSetupApi,
	confirmTx: ConfirmTxFn,
) {
	const retry = createOptimisticAction<RetryInput & { rowId: string }>({
		onMutate: ({ rowId }) => {
			collection.update(rowId, (draft) => {
				draft.error = null
			})
		},
		mutationFn: async ({ rowId: _rowId, ...input }) => {
			const result = await api.retryStep(input)
			await confirmTx(result.transactionId)
			return result
		},
	})

	const skip = createOptimisticAction<SkipInput & { rowId: string }>({
		onMutate: ({ rowId }) => {
			collection.update(rowId, (draft) => {
				draft.error = null
			})
		},
		mutationFn: async ({ rowId: _rowId, ...input }) => {
			const result = await api.skipStep(input)
			await confirmTx(result.transactionId)
			return result
		},
	})

	const updateRepositoryDirectory = createOptimisticAction<UpdateRepositoryDirectoryInput & { rowId: string }>({
		onMutate: ({ rowId }) => {
			collection.update(rowId, (draft) => {
				draft.error = null
				draft.status = 'setup_requested'
			})
		},
		mutationFn: async ({ rowId: _rowId, ...input }) => {
			const result = await api.updateRepositoryDirectory(input)
			await confirmTx(result.transactionId)
			return result
		},
	})

	return { retry, skip, updateRepositoryDirectory }
}
