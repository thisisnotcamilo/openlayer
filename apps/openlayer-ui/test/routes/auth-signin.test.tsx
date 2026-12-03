import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const auth = vi.hoisted(() => ({ signIn: vi.fn(), completeSignIn: vi.fn(), isLoading: false }))
const navigate = vi.hoisted(() => vi.fn())

vi.mock('@openlayer/auth-client/react', () => ({ useAuth: () => auth }))
vi.mock('@tanstack/react-router', () => ({
	createFileRoute: () => (options: object) => ({ ...options, useSearch: () => ({}) }),
	useNavigate: () => navigate,
}))

async function renderPage(route: 'signin' | 'callback') {
	vi.resetModules()
	const { Route } =
		route === 'signin' ? await import('@/routes/_app/auth/signin') : await import('@/routes/_app/auth/callback')
	const Page = (Route as unknown as { component: ComponentType }).component
	return render(<Page />)
}

const renderSigninPage = () => renderPage('signin')

describe('sign-in page', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		sessionStorage.clear()
		auth.signIn.mockResolvedValue(undefined)
	})

	afterEach(() => {
		vi.unstubAllEnvs()
	})

	test('a release or dev build starts sign-in on its own', async () => {
		await renderSigninPage()

		await waitFor(() => expect(auth.signIn).toHaveBeenCalledTimes(1))
	})

	test('an e2e build waits for a click before it opens the browser', async () => {
		// Given an e2e build, whose browser may hold the operator's saved identity-provider login
		vi.stubEnv('VITE_PUBLIC_E2E', '1')

		// When the signed-out app lands on the sign-in page
		await renderSigninPage()

		// Then nothing starts until someone clicks "Sign in"
		const button = await screen.findByRole('button', { name: 'Sign in' })
		expect(auth.signIn).not.toHaveBeenCalled()
		fireEvent.click(button)
		expect(auth.signIn).toHaveBeenCalledTimes(1)
	})

	test('a visit that comes back before the sign-in completes starts sign-in again', async () => {
		// Given the page sent this tab to the identity provider once
		const firstVisit = await renderSigninPage()
		await waitFor(() => expect(auth.signIn).toHaveBeenCalledTimes(1))
		firstVisit.unmount()

		// When the person goes back from the identity provider to the sign-in page
		await renderSigninPage()

		// Then the page sends them to the identity provider again instead of waiting on "Redirecting to sign in"
		await waitFor(() => expect(auth.signIn).toHaveBeenCalledTimes(2))
	})

	test('a page the browser restores from the back/forward cache starts sign-in again', async () => {
		// Given the page sent this tab to the identity provider
		await renderSigninPage()
		await waitFor(() => expect(auth.signIn).toHaveBeenCalledTimes(1))

		// When the person goes back and the browser shows the same page again, frozen mid-redirect
		const restored = new Event('pageshow')
		Object.defineProperty(restored, 'persisted', { value: true })
		window.dispatchEvent(restored)

		// Then the page sends them to the identity provider again
		await waitFor(() => expect(auth.signIn).toHaveBeenCalledTimes(2))
	})

	test('a sign-in the API refuses right after it completed does not start another one', async () => {
		// Given this tab completed a sign-in
		auth.completeSignIn.mockResolvedValue({ ok: true, returnTo: null })
		const callback = await renderPage('callback')
		await waitFor(() => expect(navigate).toHaveBeenCalled())
		callback.unmount()

		// When the API refuses the new session and the app lands on the sign-in page
		await renderSigninPage()

		// Then the page waits for a click, so a refused session cannot loop through the identity provider
		const button = await screen.findByRole('button', { name: 'Sign in' })
		expect(auth.signIn).not.toHaveBeenCalled()
		fireEvent.click(button)
		expect(auth.signIn).toHaveBeenCalledTimes(1)
	})
})
