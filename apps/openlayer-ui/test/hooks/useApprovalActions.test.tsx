import type { Approval } from '@openlayer/db/tables/approvals'
import { createCollection, localOnlyCollectionOptions } from '@tanstack/db'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useApprovalActions } from '@/hooks/useApprovalActions'

type ResolveInput = { approvalId: string; decision: 'approve' | 'deny'; comment?: string }

const api = vi.hoisted(() => ({
	resolve: undefined as unknown as ReturnType<
		typeof vi.fn<(input: ResolveInput) => Promise<{ transactionId: string }>>
	>,
	approvalsCollection: undefined as unknown,
}))

vi.mock('@/components/providers/SyncProvider', () => ({
	useSync: () => ({ approvalsCollection: api.approvalsCollection }),
	useSyncInternal: () => ({ confirmTx: { approvals: async () => {} } }),
}))
vi.mock('@/orpc/client', () => ({
	useOpenlayerApi: () => ({ client: { approvals: { resolve: api.resolve } } }),
}))

function seedPendingApprovals(...ids: string[]) {
	const approvals = createCollection(
		localOnlyCollectionOptions<Approval>({ id: crypto.randomUUID(), getKey: (row) => row.id }),
	)
	for (const id of ids) approvals.insert({ id, status: 'pending' } as Approval)
	api.approvalsCollection = approvals
}

const pendingResponses: Array<() => void> = []

function settlePendingResponses() {
	for (const settle of pendingResponses.splice(0)) settle()
}

function deferResponses() {
	api.resolve = vi.fn(
		() =>
			new Promise<{ transactionId: string }>((resolve) => {
				pendingResponses.push(() => resolve({ transactionId: 'tx' }))
			}),
	)
}

describe('useApprovalActions', () => {
	beforeEach(() => {
		api.resolve = vi.fn(async () => ({ transactionId: 'tx' }))
	})
	afterEach(async () => {
		settlePendingResponses()
		await new Promise((resolve) => setTimeout(resolve, 0))
	})

	test('Given a pending approval, when the user approves it, then the API receives an approve decision', async () => {
		seedPendingApprovals('approval-1')
		const { result } = renderHook(() => useApprovalActions())

		await result.current.approve('approval-1')

		expect(api.resolve).toHaveBeenCalledTimes(1)
		expect(api.resolve).toHaveBeenCalledWith(
			expect.objectContaining({ approvalId: 'approval-1', decision: 'approve' }),
		)
	})

	test('Given a pending approval, when the user denies it with a reason, then the API receives a deny decision and the reason', async () => {
		seedPendingApprovals('approval-1')
		const { result } = renderHook(() => useApprovalActions())

		await result.current.deny('approval-1', 'do not touch prod')

		expect(api.resolve).toHaveBeenCalledTimes(1)
		expect(api.resolve).toHaveBeenCalledWith(
			expect.objectContaining({ approvalId: 'approval-1', decision: 'deny', comment: 'do not touch prod' }),
		)
	})

	test('Given two pending approvals, when both are resolved before either request returns, then the API receives both', async () => {
		seedPendingApprovals('approval-1', 'approval-2')
		deferResponses()
		const { result } = renderHook(() => useApprovalActions())

		const first = result.current.approve('approval-1')
		const second = result.current.deny('approval-2', 'no')
		await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(2))
		settlePendingResponses()
		await Promise.all([first, second])

		expect(api.resolve.mock.calls.map(([input]) => [input.approvalId, input.decision])).toEqual([
			['approval-1', 'approve'],
			['approval-2', 'deny'],
		])
	})

	test('Given one approval, when it is approved twice before the request returns, then the API receives it once', async () => {
		seedPendingApprovals('approval-3')
		deferResponses()
		const { result } = renderHook(() => useApprovalActions())

		const first = result.current.approve('approval-3')
		const second = result.current.approve('approval-3')
		await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(1))
		settlePendingResponses()
		await Promise.all([first, second])

		expect(api.resolve).toHaveBeenCalledTimes(1)
	})
})
