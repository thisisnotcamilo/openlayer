import { ORPCError } from '@orpc/client'
import { toast } from 'sonner'
import { describe, expect, it, vi } from 'vitest'

import { handleOpenlayerApiError } from './client'

vi.mock('sonner', () => ({
	toast: { warning: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

describe('handleOpenlayerApiError invitation answers', () => {
	// Given the invite dialog, which shows these answers inline, when the API returns one, then no toast repeats it.
	it.each(['ALREADY_A_MEMBER', 'ALREADY_INVITED', 'SETUP_LINK_UNAVAILABLE'])('shows no toast for %s', (code) => {
		handleOpenlayerApiError(new ORPCError(code, { defined: true, data: { message: 'shown inline' } }), undefined)

		expect(toast.warning).not.toHaveBeenCalled()
		expect(toast.error).not.toHaveBeenCalled()
	})
})

describe('handleOpenlayerApiError UNAUTHORIZED', () => {
	it('shows nothing', () => {
		handleOpenlayerApiError(new ORPCError('UNAUTHORIZED'), undefined)

		expect(toast.warning).not.toHaveBeenCalled()
		expect(toast.error).not.toHaveBeenCalled()
	})
})
