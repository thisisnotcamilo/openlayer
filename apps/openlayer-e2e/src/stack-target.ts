// Locates the devstack the root .env points at. The suite targets nothing else.

import { realpathSync } from 'node:fs'
import { join } from 'node:path'

export interface StackTarget {
	readonly stackId: string
	/** https://app.<stack>.localhost */
	readonly appUrl: string
	readonly apiUrl: string
	readonly databaseUrl: string
	readonly repoRoot: string
}

const START_THE_STACK =
	'run `bun --bun run devstack sync --compose --seed`, then `bun --bun run openlayer`, and run the suite through `bun run test:e2e`, which loads the root .env'

export function readStackTarget(): StackTarget {
	const { DEVSTACK_ID, APP_ORIGIN, OPENLAYER_API_ORIGIN, DATABASE_URL } = process.env
	if (!DEVSTACK_ID || !APP_ORIGIN || !OPENLAYER_API_ORIGIN || !DATABASE_URL) {
		throw new Error(`No devstack in the environment: ${START_THE_STACK}`)
	}
	return {
		stackId: DEVSTACK_ID,
		appUrl: APP_ORIGIN,
		apiUrl: OPENLAYER_API_ORIGIN,
		databaseUrl: DATABASE_URL,
		repoRoot: realpathSync(join(import.meta.dirname, '../../..')),
	}
}

/** Fails fast with the command to run when the stack's API is not answering. */
export async function assertStackHealthy(target: StackTarget): Promise<void> {
	const response = await fetch(`${target.apiUrl}/health`).catch((error: unknown) => error)
	if (!(response instanceof Response) || !response.ok) {
		throw new Error(
			`The ${target.stackId} devstack API healthcheck failed (${String(response)}): ${START_THE_STACK}`,
		)
	}
}
