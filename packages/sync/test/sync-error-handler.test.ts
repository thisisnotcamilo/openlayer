import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
	createElectricSyncErrorHandler as createProductionElectricSyncErrorHandler,
	createQuerySyncErrorHandler,
	isAuthLifecycleError,
	isFetchError,
} from '../src/sync-error-handler.ts'

function createElectricSyncErrorHandler(opts: Parameters<typeof createProductionElectricSyncErrorHandler>[0]) {
	return createProductionElectricSyncErrorHandler({ authErrorRetryDelayMs: 0, ...opts })
}

/**
 * Creates an error object that matches the FetchError shape from @electric-sql/client.
 * We use duck-typing (checking error.name === 'FetchError') because Vite may bundle
 * separate copies of the client, making instanceof checks unreliable.
 */
function createFetchError(status: number, message?: string): Error & { status: number; url: string } {
	const error = new Error(message ?? `HTTP ${status}`) as Error & { status: number; url: string }
	error.name = 'FetchError'
	error.status = status
	error.url = 'https://electric.example/v1/shape'
	return error
}

function createMockLogger() {
	return {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}
}

async function invokeAfterRetryDelay<T>(invoke: () => T | Promise<T>): Promise<T> {
	const result = Promise.resolve(invoke())
	await vi.advanceTimersByTimeAsync(2_000)
	return result
}

beforeEach(() => {
	vi.useFakeTimers()
})

afterEach(() => {
	vi.useRealTimers()
})

describe('isFetchError', () => {
	test('returns true for the Electric FetchError shape', () => {
		const error = createFetchError(401)
		expect(isFetchError(error)).toBe(true)
	})

	test('returns false for regular Error', () => {
		const error = new Error('something went wrong')
		expect(isFetchError(error)).toBe(false)
	})

	test('returns false for error with wrong name', () => {
		const error = new Error('HTTP 401') as Error & { status: number }
		error.name = 'HttpError'
		error.status = 401
		expect(isFetchError(error)).toBe(false)
	})

	test('returns false for error without status', () => {
		const error = new Error('failed')
		error.name = 'FetchError'
		expect(isFetchError(error)).toBe(false)
	})

	test('returns false for error without the Electric shape URL', () => {
		const error = new Error('HTTP 401') as Error & { status: number }
		error.name = 'FetchError'
		error.status = 401
		expect(isFetchError(error)).toBe(false)
	})
})

describe('isAuthLifecycleError', () => {
	test('true for 401 and 403 FetchError', () => {
		expect(isAuthLifecycleError(createFetchError(401))).toBe(true)
		expect(isAuthLifecycleError(createFetchError(403))).toBe(true)
	})

	test('true for AccessTokenUnavailableError by name', () => {
		const error = new Error('token unavailable')
		error.name = 'AccessTokenUnavailableError'
		expect(isAuthLifecycleError(error)).toBe(true)
	})

	test('true for oRPC UNAUTHORIZED code', () => {
		const error = new Error('Unauthorized') as Error & { code: string }
		error.code = 'UNAUTHORIZED'
		expect(isAuthLifecycleError(error)).toBe(true)
	})

	test('false for a 404 FetchError', () => {
		expect(isAuthLifecycleError(createFetchError(404))).toBe(false)
	})

	test('false for a generic error', () => {
		expect(isAuthLifecycleError(new Error('network failure'))).toBe(false)
	})
})

describe('createQuerySyncErrorHandler', () => {
	test('does not log auth-lifecycle errors', () => {
		const logger = createMockLogger()
		const handler = createQuerySyncErrorHandler({
			collectionName: 'sessions',
			syncMode: 'query',
			logger: logger as any,
		})

		handler(Object.assign(new Error('Authentication is not ready'), { name: 'AccessTokenUnavailableError' }))
		handler(createFetchError(401))

		expect(logger.error).not.toHaveBeenCalled()
	})

	test('logs real errors with sync tags', () => {
		const logger = createMockLogger()
		const handler = createQuerySyncErrorHandler({
			collectionName: 'sessions',
			syncMode: 'query',
			logger: logger as any,
		})
		const error = new Error('network failure')

		handler(error)

		expect(logger.error).toHaveBeenCalledWith('Error syncing sessions via query:', error, {
			'sync.mode': 'query',
			'sync.collection': 'sessions',
		})
	})
})

describe('createElectricSyncErrorHandler', () => {
	describe('401 Unauthorized', () => {
		test('returns {} to signal retry', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			const result = await invokeAfterRetryDelay(() => handler(createFetchError(401)))

			expect(result).toEqual({})
		})

		test('waits approximately 2 seconds before returning', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
				authErrorRetryDelayMs: 2_000,
			})

			const start = performance.now()
			await invokeAfterRetryDelay(() => handler(createFetchError(401)))
			const elapsed = performance.now() - start

			// Allow some tolerance for timing
			expect(elapsed).toBeGreaterThanOrEqual(1900)
			expect(elapsed).toBeLessThan(2500)
		})

		test('logs info message', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			await invokeAfterRetryDelay(() => handler(createFetchError(401)))

			expect(logger.info).toHaveBeenCalledTimes(1)
			expect(logger.info.mock.calls[0][0]).toContain('Auth error (401)')
			expect(logger.info.mock.calls[0][0]).toContain('sessions')
		})

		test('does not log an error', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			await invokeAfterRetryDelay(() => handler(createFetchError(401)))

			expect(logger.error).not.toHaveBeenCalled()
		})

		test('reports each rejection of the credential and keeps retrying', async () => {
			// Given a daemon that counts credential rejections across its collections
			const onCredentialRejected = vi.fn()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'tasks',
				shouldRetryOnFailure: true,
				logger: createMockLogger() as any,
				onCredentialRejected,
			})

			// When the sync proxy answers 401 twice
			const results = [
				await invokeAfterRetryDelay(() => handler(createFetchError(401))),
				await invokeAfterRetryDelay(() => handler(createFetchError(401))),
			]

			// Then each rejection reaches the daemon, and the shape stream still retries
			expect(onCredentialRejected).toHaveBeenCalledTimes(2)
			expect(results).toEqual([{}, {}])
		})
	})

	describe('403 Forbidden', () => {
		test('returns {} to signal retry', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			const result = await invokeAfterRetryDelay(() => handler(createFetchError(403)))

			expect(result).toEqual({})
		})

		test('logs info message', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			await invokeAfterRetryDelay(() => handler(createFetchError(403)))

			expect(logger.info).toHaveBeenCalledTimes(1)
			expect(logger.info.mock.calls[0][0]).toContain('Auth error (403)')
		})

		test('does not report the credential as rejected', async () => {
			// Given a daemon that counts credential rejections across its collections
			const onCredentialRejected = vi.fn()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: createMockLogger() as any,
				onCredentialRejected,
			})

			// When the sync proxy accepts the credential but refuses the shape, as on a host id mismatch
			await invokeAfterRetryDelay(() => handler(createFetchError(403)))

			// Then the credential is not counted as rejected
			expect(onCredentialRejected).not.toHaveBeenCalled()
		})
	})

	describe('404 Not Found', () => {
		test('returns undefined to stop sync', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			const result = await handler(createFetchError(404))

			expect(result).toBeUndefined()
		})

		test('logs an error', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			await handler(createFetchError(404))

			expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Sync endpoint not found for sessions'))
		})
	})

	describe('409 Conflict (Electric control flow)', () => {
		test('returns {} immediately for re-sync', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			const start = performance.now()
			const result = await handler(createFetchError(409))
			const elapsed = performance.now() - start

			expect(result).toEqual({})
			// Should not have the 2s delay
			expect(elapsed).toBeLessThan(100)
		})
	})

	describe('unknown errors', () => {
		test('returns {} when shouldRetryOnFailure is true', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})

			const result = await handler(new Error('network failure'))

			expect(result).toEqual({})
		})

		test('returns undefined when shouldRetryOnFailure is false', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: false,
				logger: logger as any,
			})

			const result = await handler(new Error('network failure'))

			expect(result).toBeUndefined()
		})

		test('logs the error', async () => {
			const logger = createMockLogger()
			const handler = createElectricSyncErrorHandler({
				collectionName: 'sessions',
				shouldRetryOnFailure: true,
				logger: logger as any,
			})
			const error = new Error('network failure')

			await handler(error)

			expect(logger.error).toHaveBeenCalledWith('Error syncing sessions (url: unknown):', error)
		})
	})
})
