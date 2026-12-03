import { type CredentialSummary, Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import type { AuthContext } from './context'

const isoOrNull = (epochMs: number | null) => (epochMs === null ? null : new Date(epochMs).toISOString())

const personalAccessTokenOf = (token: CredentialSummary) => ({
	id: token.id,
	name: token.name ?? '',
	obfuscatedValue: token.obfuscatedValue,
	createdAt: new Date(token.createdAt).toISOString(),
	expiresAt: isoOrNull(token.expiresAt),
	lastUsedAt: isoOrNull(token.lastUsedAt),
})

/** Never holds a secret. */
export const listPersonalAccessTokens = (auth: Pick<AuthContext, 'userId'>) =>
	Effect.gen(function* () {
		const identity = yield* Identity
		const tokens = yield* identity.credentials.list(auth.userId, 'personal_access_token')
		return tokens.map(personalAccessTokenOf)
	})
