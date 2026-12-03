import { createHash, randomBytes } from 'node:crypto'

import type { OpenlayerClient } from '@openlayer/openlayer-api-contract/types/client'
import { OPENLAYER_CLIENTS } from '@openlayer/openlayer-api-contract/types/client'
import { and, eq, gt, isNull } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'

export const INSTALL_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000

type ClaimableInstallStateTable = {
	state_token_hash: PgColumn
	expires_at: PgColumn
	consumed_at: PgColumn
}

export type InstallStateTable = PgTable &
	ClaimableInstallStateTable & {
		requested_by_user_id: PgColumn
		return_client: PgColumn
	}

export type InstallStateDb = PostgresJsDatabase

export type InstallClaim = {
	requestedByUserId: string
	returnClient: OpenlayerClient
}

export const generateInstallState = (): string => randomBytes(32).toString('base64url')

export const hashInstallState = (state: string): string => createHash('sha256').update(state).digest('hex')

export const isClaimableInstallState = (table: ClaimableInstallStateTable, state: string, now: bigint) =>
	and(eq(table.state_token_hash, hashInstallState(state)), isNull(table.consumed_at), gt(table.expires_at, now))

function parseReturnClient(value: unknown): OpenlayerClient {
	return OPENLAYER_CLIENTS.includes(value as OpenlayerClient) ? (value as OpenlayerClient) : 'ui'
}

// The row, not the browser's session, authorizes the later exchange.
export async function createInstallState(
	db: InstallStateDb,
	table: InstallStateTable,
	input: { requestedByUserId: string; returnClient: OpenlayerClient },
): Promise<{ state: string; expiresAt: number }> {
	const state = generateInstallState()
	const expiresAt = Date.now() + INSTALL_STATE_TTL_MS

	await db.insert(table).values({
		state_token_hash: hashInstallState(state),
		requested_by_user_id: input.requestedByUserId,
		return_client: input.returnClient,
		expires_at: BigInt(expiresAt),
	} as never)

	return { state, expiresAt }
}

// One atomic claim, so a replayed callback is rejected before the provider is called.
export async function consumeInstallState(
	db: InstallStateDb,
	table: InstallStateTable,
	state: string,
): Promise<InstallClaim | null> {
	const now = BigInt(Date.now())
	const [claim] = (await db
		.update(table)
		.set({ consumed_at: now } as never)
		.where(isClaimableInstallState(table, state, now))
		.returning()) as {
		requested_by_user_id: string
		return_client: string
	}[]

	if (!claim) return null

	return {
		requestedByUserId: claim.requested_by_user_id,
		returnClient: parseReturnClient(claim.return_client),
	}
}
