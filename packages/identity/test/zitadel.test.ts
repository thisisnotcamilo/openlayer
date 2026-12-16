import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'

import { Effect, Redacted } from 'effect'
import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	IdentityProviderUnavailableError,
	LoginRejectedError,
	makeZitadelIdentityProvider,
	type ZitadelConfig,
} from '../src/index'

const ISSUER = 'https://auth.stub.test'
const WEB_CLIENT = 'web-client'
const NONCE = 'nonce-from-the-code-challenge'

interface RecordedRequest {
	readonly method: string
	readonly path: string
	readonly headers: IncomingHttpHeaders
	readonly body: string
}

/** An OIDC provider on loopback that answers like Zitadel and signs with real keys. */
const stub = {
	server: null as Server | null,
	url: '',
	reportedIssuer: ISSUER,
	servedKeys: [] as Array<JWK>,
	jwksFetches: 0,
	requests: [] as Array<RecordedRequest>,
	replies: new Map<string, Array<{ status: number; body: unknown }>>(),
	reply(path: string, status: number, body: unknown) {
		this.replies.set(path, [...(this.replies.get(path) ?? []), { status, body }])
	},
}

let signingKey: CryptoKey
let signingJwk: JWK
let rotatedKey: CryptoKey
let rotatedJwk: JWK
let ellipticKey: CryptoKey
let ellipticJwk: JWK

beforeAll(async () => {
	const first = await generateKeyPair('RS256')
	const rotated = await generateKeyPair('RS256')
	const elliptic = await generateKeyPair('ES256')
	signingKey = first.privateKey
	signingJwk = { ...(await exportJWK(first.publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' }
	rotatedKey = rotated.privateKey
	rotatedJwk = { ...(await exportJWK(rotated.publicKey)), kid: 'key-2', alg: 'RS256', use: 'sig' }
	ellipticKey = elliptic.privateKey
	ellipticJwk = { ...(await exportJWK(elliptic.publicKey)), kid: 'key-ec', alg: 'ES256', use: 'sig' }
	stub.server = createServer((request, response) => {
		const chunks: Array<Buffer> = []
		request.on('data', (chunk: Buffer) => chunks.push(chunk))
		request.on('end', () => {
			const path = (request.url ?? '').split('?')[0] ?? ''
			stub.requests.push({
				method: request.method ?? '',
				path,
				headers: request.headers,
				body: Buffer.concat(chunks).toString(),
			})
			const send = (status: number, body: unknown) => {
				response.writeHead(status, { 'content-type': 'application/json' })
				response.end(JSON.stringify(body))
			}
			if (path === '/.well-known/openid-configuration') {
				return send(200, {
					issuer: stub.reportedIssuer,
					authorization_endpoint: `${ISSUER}/oauth/v2/authorize`,
					token_endpoint: `${ISSUER}/oauth/v2/token`,
					jwks_uri: `${ISSUER}/oauth/v2/keys`,
					device_authorization_endpoint: `${ISSUER}/oauth/v2/device_authorization`,
					end_session_endpoint: `${ISSUER}/oidc/v1/end_session`,
				})
			}
			if (path === '/oauth/v2/keys') {
				stub.jwksFetches += 1
				return send(200, { keys: stub.servedKeys })
			}
			const next = stub.replies.get(path)?.shift()
			return next ? send(next.status, next.body) : send(404, { error: 'unscripted' })
		})
	})
	await new Promise<void>((resolve) => stub.server?.listen(0, '127.0.0.1', resolve))
	const address = stub.server.address()
	if (!address || typeof address === 'string') throw new Error('stub did not bind')
	stub.url = `http://127.0.0.1:${address.port}`
})

afterAll(() => new Promise<void>((resolve) => stub.server?.close(() => resolve())))

beforeEach(() => {
	stub.reportedIssuer = ISSUER
	// Zitadel advertises ES256 as well, so a published elliptic key must still not verify an ID token.
	stub.servedKeys = [signingJwk, ellipticJwk]
	stub.jwksFetches = 0
	stub.requests = []
	stub.replies.clear()
})

afterEach(() => {
	vi.useRealTimers()
})

const config = (overrides: Partial<ZitadelConfig> = {}): ZitadelConfig => ({
	issuer: ISSUER,
	internalUrl: stub.url,
	organizationId: 'org-1',
	clients: {
		web: { clientId: WEB_CLIENT, clientSecret: null },
		desktop: { clientId: 'desktop-client', clientSecret: null },
		cli: { clientId: 'cli-client', clientSecret: null },
		plugin: { clientId: 'cli-client', clientSecret: null },
		tui: { clientId: 'cli-client', clientSecret: null },
	},
	serviceAccount: { clientId: 'openlayer-api', clientSecret: Redacted.make('service-secret') },
	...overrides,
})

const provider = (overrides?: Partial<ZitadelConfig>) =>
	Effect.runPromise(makeZitadelIdentityProvider(config(overrides)))

const idToken = (input: {
	key?: CryptoKey
	header?: { alg: string; kid?: string }
	issuer?: string
	audience?: Array<string>
	azp?: string
	nonce?: string | null
}) =>
	new SignJWT({
		azp: input.azp ?? WEB_CLIENT,
		...(input.nonce === null ? {} : { nonce: input.nonce ?? NONCE }),
		email: 'ana@example.test',
		email_verified: true,
		given_name: 'Placeholder',
	})
		.setProtectedHeader(input.header ?? { alg: 'RS256', kid: 'key-1' })
		.setIssuer(input.issuer ?? ISSUER)
		// Zitadel lists every application of the project, plus the project id, in `aud`.
		.setAudience(input.audience ?? [WEB_CLIENT, 'cloud-client', 'project-1'])
		.setSubject('subject-1')
		.setIssuedAt()
		.setExpirationTime('5m')
		.sign(input.key ?? signingKey)

const redemption = (identityProvider: Awaited<ReturnType<typeof provider>>) =>
	identityProvider.redeemAuthorizationCode({
		client: 'web',
		redirectUri: 'https://app.test/auth/callback',
		code: 'code-1',
		codeVerifier: 'verifier-1',
		expectedNonce: NONCE,
	})

const errorOf = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect))

function bodyOf(path: string) {
	const request = stub.requests.findLast((recorded) => recorded.path === path)
	return { headers: request?.headers ?? {}, form: Object.fromEntries(new URLSearchParams(request?.body ?? '')) }
}

describe('Zitadel identity provider against a local OIDC stub', () => {
	it('sends Host and X-Forwarded-Proto from the issuer when calling the internal URL', async () => {
		await provider()
		const discovery = stub.requests.find((request) => request.path === '/.well-known/openid-configuration')
		expect(discovery?.headers.host).toBe('auth.stub.test')
		expect(discovery?.headers['x-forwarded-proto']).toBe('https')
	})

	it('fails startup when discovery reports another issuer', async () => {
		// Given Zitadel derives the issuer from a Host header that does not match the canonical URL
		stub.reportedIssuer = 'http://auth.stub.test:8080'
		// When the provider starts, then it refuses to run
		expect(await errorOf(makeZitadelIdentityProvider(config()))).toBeInstanceOf(IdentityProviderUnavailableError)
	})

	it('builds the authorize URL on the issuer with PKCE, the caller nonce and no offline_access', async () => {
		const url = new URL(
			(await provider()).authorizationUrl({
				client: 'web',
				redirectUri: 'https://app.test/auth/callback',
				codeChallenge: 'challenge-1',
				state: 'state-1',
				nonce: 'challenge-1',
			}),
		)
		expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/oauth/v2/authorize`)
		expect(Object.fromEntries(url.searchParams)).toEqual({
			response_type: 'code',
			client_id: WEB_CLIENT,
			redirect_uri: 'https://app.test/auth/callback',
			scope: 'openid profile email',
			state: 'state-1',
			nonce: 'challenge-1',
			code_challenge: 'challenge-1',
			code_challenge_method: 'S256',
		})
	})

	it('redeems a code for a public client and returns the verified identity', async () => {
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 200, { access_token: 'opaque', id_token: await idToken({}) })
		expect(await Effect.runPromise(redemption(identityProvider))).toEqual({
			subject: 'subject-1',
			email: 'ana@example.test',
			emailVerified: true,
			firstName: null,
			lastName: null,
		})
		const { headers, form } = bodyOf('/oauth/v2/token')
		expect(headers.authorization).toBeUndefined()
		expect(form).toEqual({
			grant_type: 'authorization_code',
			code: 'code-1',
			redirect_uri: 'https://app.test/auth/callback',
			code_verifier: 'verifier-1',
			client_id: WEB_CLIENT,
		})
	})

	it('authenticates a client that has a secret with HTTP Basic instead of a client_id field', async () => {
		const identityProvider = await provider({
			clients: { ...config().clients, web: { clientId: WEB_CLIENT, clientSecret: Redacted.make('web-secret') } },
		})
		stub.reply('/oauth/v2/token', 200, { id_token: await idToken({}) })
		await Effect.runPromise(redemption(identityProvider))
		const { headers, form } = bodyOf('/oauth/v2/token')
		expect(headers.authorization).toBe(`Basic ${Buffer.from(`${WEB_CLIENT}:web-secret`).toString('base64')}`)
		expect(form.client_id).toBeUndefined()
	})

	it.each([
		['the issuer is not the canonical one', () => idToken({ issuer: 'https://other.test' })],
		['the audience does not contain the client', () => idToken({ audience: ['cloud-client', 'project-1'] })],
		['azp names a sibling application although aud contains the client', () => idToken({ azp: 'cloud-client' })],
		['the nonce is not the expected one', () => idToken({ nonce: 'another-nonce' })],
		['the nonce is missing', () => idToken({ nonce: null })],
		[
			'it is signed with ES256 by a key the provider publishes',
			() => idToken({ key: ellipticKey, header: { alg: 'ES256', kid: 'key-ec' } }),
		],
		[
			'it is signed with HS256',
			() =>
				new SignJWT({ azp: WEB_CLIENT, nonce: NONCE, email: 'ana@example.test' })
					.setProtectedHeader({ alg: 'HS256', kid: 'key-1' })
					.setIssuer(ISSUER)
					.setAudience(WEB_CLIENT)
					.setSubject('subject-1')
					.setExpirationTime('5m')
					.sign(new TextEncoder().encode('a-shared-secret-of-at-least-32-bytes')),
		],
	])('rejects an ID token when %s', async (_scenario, token) => {
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 200, { id_token: await token() })
		expect(await errorOf(redemption(identityProvider))).toEqual(
			new LoginRejectedError({ reason: 'id_token_invalid' }),
		)
	})

	it('refetches the key set for an unknown kid at most once per minute', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-11-10T12:00:00Z'))
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 200, { id_token: await idToken({}) })
		await Effect.runPromise(redemption(identityProvider))
		expect(stub.jwksFetches).toBe(1)

		// Given Zitadel rotated to key-2 within the minute after the last fetch
		stub.servedKeys = [signingJwk, ellipticJwk, rotatedJwk]
		stub.reply('/oauth/v2/token', 200, {
			id_token: await idToken({ key: rotatedKey, header: { alg: 'RS256', kid: 'key-2' } }),
		})
		// Then the unknown kid is refused without another fetch
		expect(await errorOf(redemption(identityProvider))).toEqual(
			new LoginRejectedError({ reason: 'id_token_invalid' }),
		)
		expect(stub.jwksFetches).toBe(1)

		// When a minute has passed, the unknown kid forces one refetch and verifies
		vi.setSystemTime(new Date('2026-11-10T12:01:01Z'))
		stub.reply('/oauth/v2/token', 200, {
			id_token: await idToken({ key: rotatedKey, header: { alg: 'RS256', kid: 'key-2' } }),
		})
		await Effect.runPromise(redemption(identityProvider))
		expect(stub.jwksFetches).toBe(2)

		// And a further unknown kid in that minute triggers no fetch
		stub.reply('/oauth/v2/token', 200, { id_token: await idToken({ header: { alg: 'RS256', kid: 'key-3' } }) })
		expect(await errorOf(redemption(identityProvider))).toEqual(
			new LoginRejectedError({ reason: 'id_token_invalid' }),
		)
		expect(stub.jwksFetches).toBe(2)
	})

	it('maps invalid_grant to a login rejection and a server error to provider unavailable', async () => {
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 400, { error: 'invalid_grant', error_description: 'invalid code_verifier' })
		expect(await errorOf(redemption(identityProvider))).toEqual(new LoginRejectedError({ reason: 'invalid_grant' }))
		stub.reply('/oauth/v2/token', 502, { message: 'bad gateway' })
		expect(await errorOf(redemption(identityProvider))).toBeInstanceOf(IdentityProviderUnavailableError)
	})

	it('starts a device authorization and points the person at the Login UI v2 device page', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-11-10T12:00:00Z'))
		const identityProvider = await provider()
		stub.reply('/oauth/v2/device_authorization', 200, {
			device_code: 'device-1',
			user_code: 'MPGD-XBNF',
			verification_uri: `${ISSUER}/device`,
			verification_uri_complete: `${ISSUER}/device?user_code=MPGD-XBNF`,
			expires_in: 300,
			interval: 5,
		})
		expect(await Effect.runPromise(identityProvider.startDeviceAuthorization('cli'))).toEqual({
			deviceCode: 'device-1',
			userCode: 'MPGD-XBNF',
			verificationUriComplete: `${ISSUER}/ui/v2/login/device?user_code=MPGD-XBNF`,
			intervalSeconds: 5,
			expiresAt: Date.parse('2026-11-10T12:05:00Z'),
		})
		expect(bodyOf('/oauth/v2/device_authorization').form).toEqual({
			scope: 'openid profile email',
			client_id: 'cli-client',
		})
	})

	it.each([
		['authorization_pending', { status: 'pending' }],
		['slow_down', { status: 'slow_down', intervalSeconds: 10 }],
		['expired_token', new LoginRejectedError({ reason: 'device_code_expired' })],
		['access_denied', new LoginRejectedError({ reason: 'access_denied' })],
		['invalid_grant', new LoginRejectedError({ reason: 'invalid_grant' })],
	])('maps a device poll answered with %s', async (error, expected) => {
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 400, { error })
		const poll = identityProvider.pollDeviceAuthorization({ client: 'cli', deviceCode: 'device-1' })
		expect(
			await Effect.runPromise(
				Effect.match(poll, { onFailure: (failure) => failure, onSuccess: (outcome) => outcome }),
			),
		).toEqual(expected)
		expect(bodyOf('/oauth/v2/token').form).toEqual({
			grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
			device_code: 'device-1',
			client_id: 'cli-client',
		})
	})

	it('completes a device poll with an ID token that carries no nonce', async () => {
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 200, {
			id_token: await idToken({ azp: 'cli-client', audience: ['cli-client'], nonce: null }),
		})
		expect(
			await Effect.runPromise(
				identityProvider.pollDeviceAuthorization({ client: 'plugin', deviceCode: 'device-1' }),
			),
		).toEqual({
			status: 'complete',
			identity: {
				subject: 'subject-1',
				email: 'ana@example.test',
				emailVerified: true,
				firstName: null,
				lastName: null,
			},
		})
	})

	it('reuses the service-account token across admin calls and creates a person once', async () => {
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 200, { access_token: 'service-token', expires_in: 43199 })
		stub.reply('/zitadel.user.v2.UserService/ListUsers', 200, { result: [] })
		stub.reply('/zitadel.user.v2.UserService/AddHumanUser', 200, { userId: 'subject-9' })
		stub.reply('/zitadel.user.v2.UserService/ListUsers', 200, { result: [{ userId: 'subject-9' }] })
		const ensure = identityProvider.ensureUser({ email: 'ana@example.test', firstName: 'Ana', lastName: null })
		expect(await Effect.runPromise(ensure)).toEqual({ subject: 'subject-9' })
		expect(await Effect.runPromise(ensure)).toEqual({ subject: 'subject-9' })

		expect(stub.requests.filter((request) => request.path === '/oauth/v2/token')).toHaveLength(1)
		const { form, headers } = bodyOf('/oauth/v2/token')
		expect(form).toEqual({
			grant_type: 'client_credentials',
			scope: 'openid urn:zitadel:iam:org:project:id:zitadel:aud',
		})
		expect(headers.authorization).toBe(`Basic ${Buffer.from('openlayer-api:service-secret').toString('base64')}`)
		const added = stub.requests.find((request) => request.path === '/zitadel.user.v2.UserService/AddHumanUser')
		expect(added?.headers.authorization).toBe('Bearer service-token')
		expect(JSON.parse(added?.body ?? '{}')).toEqual({
			organization: { orgId: 'org-1' },
			username: 'ana@example.test',
			profile: { givenName: 'Ana', familyName: 'ana' },
			email: { email: 'ana@example.test', isVerified: true },
		})
	})

	it('treats a repeated deactivation as already done', async () => {
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 200, { access_token: 'service-token', expires_in: 43199 })
		stub.reply('/zitadel.user.v2.UserService/DeactivateUser', 400, {
			code: 'failed_precondition',
			message: 'User already inactive (COMMAND-5gunjw0cd7)',
		})
		stub.reply('/zitadel.user.v2.UserService/DeactivateUser', 400, {
			code: 'failed_precondition',
			message: 'User not found (X)',
		})
		await Effect.runPromise(identityProvider.setLoginEnabled('subject-1', false))
		expect(await errorOf(identityProvider.setLoginEnabled('subject-1', false))).toBeInstanceOf(
			IdentityProviderUnavailableError,
		)
	})

	it('builds setup links on Login UI v2 pages', async () => {
		const identityProvider = await provider()
		stub.reply('/oauth/v2/token', 200, { access_token: 'service-token', expires_in: 43199 })
		stub.reply('/zitadel.user.v2.UserService/CreateInviteCode', 200, { inviteCode: 'ABC123' })
		stub.reply('/zitadel.user.v2.UserService/PasswordReset', 200, { verificationCode: 'XYZ789' })
		const link = (purpose: 'invite' | 'password_reset') =>
			Effect.runPromise(identityProvider.createSetupLink({ subject: 'subject-1', purpose }))
		expect(await link('invite')).toEqual({
			url: `${ISSUER}/ui/v2/login/verify?userId=subject-1&code=ABC123&invite=true`,
		})
		expect(await link('password_reset')).toEqual({
			url: `${ISSUER}/ui/v2/login/password/set?code=XYZ789&userId=subject-1&organization=org-1`,
		})
		expect(JSON.parse(stub.requests.at(-1)?.body ?? '{}')).toEqual({ userId: 'subject-1', returnCode: {} })
	})
})
