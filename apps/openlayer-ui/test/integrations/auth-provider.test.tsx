import { cleanup, render, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { AuthProvider } from '@/integrations/auth/AuthProvider'
import { consumeAuthReturnTo } from '@/utils/auth-route-state'

const navigate = vi.hoisted(() => vi.fn())
const location = vi.hoisted(() => ({ pathname: '/', search: {} as Record<string, unknown> }))

vi.mock('@openlayer/auth-client/react', () => ({
	AuthProvider: ({ children }: PropsWithChildren) => children,
	useAuth: () => ({ isLoading: false, user: null }),
}))
vi.mock('@tanstack/react-router', () => ({
	useLocation: () => location,
	useNavigate: () => navigate,
}))

function visitSignedOut(pathname: string, search: Record<string, unknown> = {}) {
	location.pathname = pathname
	location.search = search
	render(
		<AuthProvider>
			<p>app</p>
		</AuthProvider>,
	)
}

describe('AuthProvider for a signed-out visitor', () => {
	beforeEach(() => {
		navigate.mockReset()
		sessionStorage.clear()
	})

	afterEach(cleanup)

	test('an app route sends the visitor to sign-in', async () => {
		// Given no signed-in user
		// When the visitor opens an app route
		visitSignedOut('/tasks/task-1')

		// Then the app navigates to the sign-in page instead of spinning on the boot screen
		await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/auth/signin' }))
	})

	test('a deep link is remembered so sign-in lands back on it', async () => {
		// Given no signed-in user
		// When the visitor opens a shared task link with a session selected
		visitSignedOut('/tasks/task-1', { session: 'session-1' })
		await waitFor(() => expect(navigate).toHaveBeenCalled())

		// Then the sign-in callback finds that link as the place to return to
		expect(consumeAuthReturnTo()).toMatchObject({ pathname: '/tasks/task-1', search: { session: 'session-1' } })
	})
})
