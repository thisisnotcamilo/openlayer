import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Identity, IdentityProviderUnavailableError } from '@openlayer/identity'
import { ConfigProvider, Effect, Layer } from 'effect'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PostgresDbLive } from '../../src/effects/services/postgres/postgres-db.service'
import { IdentityLive } from '../../src/identity'

const browserLogin = {
	client: 'web',
	redirectUri: 'https://app.identity.test/auth/callback',
	codeChallenge: 'a'.repeat(43),
	state: 'state-0123456789abcdef',
} as const

const provisioning = {
	clients: Object.fromEntries(
		['web', 'desktop', 'cli', 'plugin'].map((client) => [client, { clientId: `${client}-id`, clientSecret: null }]),
	),
	serviceAccount: { clientId: 'openlayer-api', clientSecret: 'service-account-secret' },
}

/** Starts a browser login on the Identity the app runtime would build from this environment. */
const beginBrowserLoginWith = (environment: Record<string, string>) =>
	Effect.runPromise(
		Effect.gen(function* () {
			const identity = yield* Identity
			return () => identity.login.beginBrowserLogin(browserLogin)
		}).pipe(
			Effect.provide(
				IdentityLive.pipe(
					Layer.provide(PostgresDbLive({} as never)),
					Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(environment))),
				),
			),
		),
	)

describe('IdentityLive', () => {
	let directory = ''
	let provisioningFile = ''
	let discovery: Server | undefined
	let discoveryUrl = ''

	beforeAll(async () => {
		directory = await mkdtemp(join(tmpdir(), 'identity-live-'))
		provisioningFile = join(directory, 'provisioning.json')
		await writeFile(provisioningFile, JSON.stringify(provisioning))
		const otherIssuer = 'https://another-issuer.identity.test'
		discovery = createServer((_request, response) => {
			response.writeHead(200, { 'content-type': 'application/json' })
			response.end(
				JSON.stringify({
					issuer: otherIssuer,
					authorization_endpoint: `${otherIssuer}/oauth/v2/authorize`,
					token_endpoint: `${otherIssuer}/oauth/v2/token`,
					jwks_uri: `${otherIssuer}/oauth/v2/keys`,
					device_authorization_endpoint: `${otherIssuer}/oauth/v2/device_authorization`,
					end_session_endpoint: `${otherIssuer}/oidc/v1/end_session`,
				}),
			)
		})
		await new Promise<void>((resolve) => discovery?.listen(0, '127.0.0.1', resolve))
		discoveryUrl = `http://127.0.0.1:${(discovery.address() as AddressInfo).port}`
	})

	afterAll(async () => {
		discovery?.close()
		await rm(directory, { recursive: true, force: true })
	})

	it('answers sign-in with provider unavailable when Zitadel is not configured', async () => {
		const beginBrowserLogin = await beginBrowserLoginWith({})

		expect(beginBrowserLogin).toThrow(IdentityProviderUnavailableError)
	})

	it('keeps the API up when Zitadel is configured but not provisioned', async () => {
		// Given an issuer and a provisioning file path where nothing has been written yet
		// When the app runtime builds Identity
		// Then it builds, and sign-in answers provider unavailable instead of failing the runtime
		const beginBrowserLogin = await beginBrowserLoginWith({
			ZITADEL_ISSUER: 'https://auth.identity.test',
			ZITADEL_PROVISIONING_FILE: join(directory, 'missing.json'),
		})

		expect(beginBrowserLogin).toThrow(IdentityProviderUnavailableError)
	})

	it('keeps the API up when Zitadel discovery fails at startup', async () => {
		// Given a provisioned Zitadel whose discovery reports another issuer than the configured one
		// When the app runtime builds Identity
		// Then it builds, and sign-in answers provider unavailable
		const beginBrowserLogin = await beginBrowserLoginWith({
			ZITADEL_ISSUER: 'https://auth.identity.test',
			ZITADEL_INTERNAL_URL: discoveryUrl,
			ZITADEL_PROVISIONING_FILE: provisioningFile,
		})

		expect(beginBrowserLogin).toThrow(IdentityProviderUnavailableError)
	})
})
