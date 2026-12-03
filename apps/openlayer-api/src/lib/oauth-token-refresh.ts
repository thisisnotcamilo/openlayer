import type { linearIntegrations } from '@openlayer/db/tables/linear-integrations'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'

import type { OAuthClientCredentials } from './oauth-client-credentials'

type OAuthIntegrationTable = typeof linearIntegrations

type OAuthIntegrationTokens = {
	readonly refresh_token: string
	readonly token_expires_at: bigint
}

const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000

export function isAccessTokenExpiring(integration: OAuthIntegrationTokens): boolean {
	return integration.token_expires_at < BigInt(Date.now() + TOKEN_REFRESH_MARGIN_MS)
}

/**
 * Exchanges the stored refresh token for a new access token and persists both. A rejected refresh
 * marks the integration as needing reauthorization, unless another request already rotated the
 * token, which the compare on token_expires_at detects.
 */
export async function refreshOAuthAccessToken(input: {
	readonly db: PostgresJsDatabase
	readonly table: OAuthIntegrationTable
	readonly integration: OAuthIntegrationTokens
	readonly tokenUrl: string
	readonly bodyEncoding: 'json' | 'form'
	readonly oauthClient: OAuthClientCredentials
	readonly reauthRequiredError: () => Error
}): Promise<string> {
	const { db, table, integration } = input
	const params = {
		grant_type: 'refresh_token',
		client_id: input.oauthClient.clientId,
		client_secret: input.oauthClient.clientSecret,
		refresh_token: integration.refresh_token,
	}
	const response = await fetch(
		input.tokenUrl,
		input.bodyEncoding === 'json'
			? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) }
			: {
					method: 'POST',
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams(params),
				},
	)

	if (!response.ok) {
		await db
			.update(table)
			.set({ needs_reauth: true, updated_at: BigInt(Date.now()) })
			.where(eq(table.token_expires_at, integration.token_expires_at))
		throw input.reauthRequiredError()
	}

	const tokens = (await response.json()) as { access_token: string; refresh_token: string; expires_in: number }

	await db.update(table).set({
		access_token: tokens.access_token,
		refresh_token: tokens.refresh_token,
		token_expires_at: BigInt(Date.now() + tokens.expires_in * 1000),
		needs_reauth: false,
		updated_at: BigInt(Date.now()),
	})

	return tokens.access_token
}
