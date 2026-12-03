import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { useStreamDB } from '@/hooks/useStreamDB'

const authorizedFetch = vi.hoisted(() =>
	vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>(() => {})),
)

vi.mock('@openlayer/auth-client/react', () => ({
	useAuth: () => ({ authorizedFetch, isLoading: false }),
}))
vi.mock('@/orpc/client', () => ({
	useOpenlayerApi: () => ({
		client: { durableStreams: { sessions: { getOrHydrate: async () => ({ streams: [] }) } } },
	}),
}))

function wrapper({ children }: PropsWithChildren) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

function requestedUrl(input: RequestInfo | URL): URL {
	return new URL(input instanceof Request ? input.url : input)
}

describe('useStreamDB', () => {
	afterEach(cleanup)

	test('reads live session output from the electric proxy sessions stream mount', async () => {
		// Given a session whose stream the API has hydrated
		// When the session page opens its stream
		renderHook(() => useStreamDB('session-1'), { wrapper })

		// Then the browser requests /streams/sessions/<id>, the only proxy mount that serves session
		// streams (open-stream-revocation.test.ts in the electric proxy pins the same path);
		// /v2/streams answers 404 for sessions, so live output would never show
		await waitFor(() => expect(authorizedFetch).toHaveBeenCalled())
		expect(requestedUrl(authorizedFetch.mock.calls[0]![0]).pathname).toBe('/streams/sessions/session-1')
	})
})
