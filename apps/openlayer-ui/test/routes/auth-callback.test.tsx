import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentType } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const auth = vi.hoisted(() => ({ completeSignIn: vi.fn(), signIn: vi.fn() }))
const navigate = vi.hoisted(() => vi.fn())

vi.mock('@openlayer/auth-client/react', () => ({ useAuth: () => auth }))
vi.mock('@tanstack/react-router', () => ({
	createFileRoute: () => (options: object) => options,
	useNavigate: () => navigate,
}))

import { Route } from '@/routes/_app/auth/callback'
import { captureAuthReturnToState, storeAuthReturnTo } from '@/utils/auth-route-state'

const CallbackPage = (Route as unknown as { component: ComponentType }).component

describe('sign-in callback page', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		sessionStorage.clear()
	})

	test('a completed sign-in replaces the callback with the route stored before sign-in', async () => {
		// Given the auth enforcer stored the page the user was sent away from
		storeAuthReturnTo(captureAuthReturnToState('/tasks/task-1', { artifactId: 'artifact-1' }))
		auth.completeSignIn.mockResolvedValue({ ok: true, returnTo: null })

		// When the identity provider redirects back to the callback page
		render(<CallbackPage />)

		// Then the page completes the sign-in with its own URL and goes back to that page
		await waitFor(() =>
			expect(navigate).toHaveBeenCalledWith({
				to: '/tasks/task-1',
				search: { artifactId: 'artifact-1' },
				replace: true,
			}),
		)
		expect(auth.completeSignIn).toHaveBeenCalledWith(window.location.href)
	})

	test('a completed sign-in without a stored route goes home', async () => {
		auth.completeSignIn.mockResolvedValue({ ok: true, returnTo: null })

		render(<CallbackPage />)

		await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/', replace: true }))
	})

	test('a refused sign-in shows the reason and starts sign-in again on request', async () => {
		// Given the API refuses the sign-in because no account matches the person
		auth.completeSignIn.mockResolvedValue({ ok: false, reason: 'no_account' })
		auth.signIn.mockResolvedValue(undefined)

		// When the callback page completes the sign-in
		render(<CallbackPage />)

		// Then it explains the refusal, stays on the page, and "Try again" starts a new sign-in
		expect(await screen.findByText(/No account exists for this sign-in/)).toBeInTheDocument()
		expect(navigate).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
		expect(auth.signIn).toHaveBeenCalledTimes(1)
	})
})
