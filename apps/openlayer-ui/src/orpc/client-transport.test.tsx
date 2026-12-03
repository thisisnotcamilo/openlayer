import { AuthProvider } from '@openlayer/auth-client/react'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { useOpenlayerApi } from './client'

vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => vi.fn(),
	useLocation: ({ select }: { select: (location: { pathname: string }) => unknown }) => select({ pathname: '/' }),
}))

const webSession = ({ children }: { children: ReactNode }) => (
	<AuthProvider
		apiUrl="https://api.openlayer.test"
		client="web"
		redirectUri="https://app.openlayer.test/auth/callback"
		store={null}
		postLogoutRedirectUri={null}
	>
		{children}
	</AuthProvider>
)

const isSessionLookup = (request: Request) => request.url.includes('/auth/session/me')

describe('openlayer API client transport', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	test('in cookie mode a request carries the session cookie and no Authorization header', async () => {
		// Given the web client, whose session lives in the httpOnly cookie
		const sent: Request[] = []
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input, init)
				sent.push(request)
				return isSessionLookup(request)
					? Response.json(
							{ defined: true, code: 'UNAUTHORIZED', status: 401, message: 'Unauthorized' },
							{ status: 401 },
						)
					: Response.json({})
			}),
		)
		const { result } = renderHook(() => useOpenlayerApi(), { wrapper: webSession })

		// When a component calls the API
		await result.current.client.auth.user.info({}).catch(() => undefined)

		// Then the request is credentialed and holds no bearer
		await waitFor(() => expect(sent.some((request) => !isSessionLookup(request))).toBe(true))
		const request = sent.find((candidate) => !isSessionLookup(candidate))
		expect(request?.credentials).toBe('include')
		expect(request?.headers.has('authorization')).toBe(false)
	})
})
