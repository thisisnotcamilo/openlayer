/**
 * Collection Assertion Helpers
 *
 * Utilities for waiting on collection sync in tests.
 *
 * These helpers are framework-agnostic: failures throw plain `Error`s instead of
 * using a test runner's `expect`, so they work under any runner (Vitest, bun:test, ...)
 * and on any runtime (Node, Bun).
 *
 * NOTE: We use permissive `any` types in several places to avoid complex
 * generic inference issues with @tanstack/db's Collection types. The runtime
 * behavior is identical; we just skip compile-time type checking for these utilities.
 */
import { setTimeout as sleep } from 'node:timers/promises'

// =============================================================================
// Types
// =============================================================================

export type WaitOptions = {
	timeout?: number
	interval?: number
}

type AnyCollection = any

// =============================================================================
// Waiting Utilities
// =============================================================================

/**
 * Wait for a collection to reach 'ready' status
 */
export async function waitForReady(collection: AnyCollection, opts?: WaitOptions): Promise<void> {
	const timeout = opts?.timeout ?? 10_000
	const interval = opts?.interval ?? 100
	const start = Date.now()

	while (collection.status !== 'ready') {
		if (Date.now() - start > timeout) {
			throw new Error(
				`Collection did not reach 'ready' status within ${timeout}ms. Current status: ${collection.status}`,
			)
		}
		await sleep(interval)
	}
}

/**
 * Wait for a condition to be true
 */
export async function waitFor(condition: () => boolean, opts?: WaitOptions): Promise<void> {
	const timeout = opts?.timeout ?? 10_000
	const interval = opts?.interval ?? 250
	const start = Date.now()

	while (!condition()) {
		if (Date.now() - start > timeout) {
			throw new Error(`Condition did not become true within ${timeout}ms`)
		}
		await sleep(interval)
	}
}

/**
 * Wait for an item to appear in a collection
 */
export async function waitForItem<T extends { id: string }>(
	collection: AnyCollection,
	itemId: string,
	opts?: WaitOptions,
): Promise<T> {
	await waitFor(() => collection.has(itemId), opts)
	return collection.get(itemId) as T
}

/**
 * Wait for an item to disappear from a collection
 */
export async function waitForItemRemoved(collection: AnyCollection, itemId: string, opts?: WaitOptions): Promise<void> {
	await waitFor(() => !collection.has(itemId), opts)
}

// =============================================================================
// Sync Verification
// =============================================================================

/**
 * Full setup for a live query collection:
 * 1. Wait for underlying Electric collection to be ready
 * 2. Subscribe to live query collection
 * 3. Wait for live query collection to be ready
 *
 * Returns an unsubscribe function.
 */
export async function setupLiveQuery(
	electricCollection: AnyCollection,
	liveCollection: AnyCollection,
	opts?: WaitOptions,
): Promise<() => void> {
	// Wait for Electric collection to connect
	await waitForReady(electricCollection, opts)

	// Subscribe to live query
	const unsubscribe = liveCollection.subscribeChanges(() => {})

	// Wait for live query to process initial data
	await waitForReady(liveCollection, opts)

	// EXPERIMENT: Testing delay threshold
	// NO DELAY for hypothesis testing
	// await sleep(5)

	return unsubscribe
}
