// The only module that knows the identity provider is Zitadel. Every quirk from the phase 2 Zitadel
// probes is handled here: the Host-derived issuer, the internal URL with a Host override, `aud`
// listing every project app, the v1 device page, the service-account token, `returnCode` links.

import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'

import { Clock, Effect, Redacted, Schema } from 'effect'
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose'

import {
	type BrowserClientKind,
	type DeviceClientKind,
	IdentityProviderUnavailableError,
	LoginRejectedError,
	type LoginRejection,
} from '../domain'
import type { DevicePollOutcome, IdentityProvider, SetupLinkPurpose, VerifiedIdentity } from './identity-provider'

export interface ZitadelConfig {
	/**
	 * Canonical external issuer. Zitadel derives `iss` from the request Host header, so this is
	 * pinned and startup fails when discovery reports a different issuer.
	 */
	readonly issuer: string
	/**
	 * Base URL on a private network (the compose network or loopback). When set, server-to-server
	 * calls go here with Host and X-Forwarded-Proto taken from `issuer`, as the Login UI container
	 * does with CUSTOM_REQUEST_HEADERS. When null, calls go to `issuer`.
	 */
	readonly internalUrl: string | null
	/** The one Zitadel organization that holds every person of every tenant. */
	readonly organizationId: string
	/** Zitadel applications. Clients never see these ids; cli, plugin and tui may share one. */
	readonly clients: Record<
		BrowserClientKind | DeviceClientKind,
		{ readonly clientId: string; readonly clientSecret: Redacted.Redacted | null }
	>
	/** Machine user with ORG_USER_MANAGER on `organizationId`, authenticated with client_credentials. */
	readonly serviceAccount: { readonly clientId: string; readonly clientSecret: Redacted.Redacted }
}

const LOGIN_SCOPE = 'openid profile email'
const SERVICE_ACCOUNT_SCOPE = 'openid urn:zitadel:iam:org:project:id:zitadel:aud'
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const JWKS_REFETCH_COOLDOWN_MS = 60_000
const SERVICE_TOKEN_EXPIRY_MARGIN_MS = 60_000
const REQUEST_TIMEOUT_MS = 10_000
const PAGE_SIZE = 100
// RFC 8628 3.5: after slow_down the client adds 5 seconds to Zitadel's default 5 second interval.
const SLOW_DOWN_INTERVAL_SECONDS = 10

/** Device token endpoint refusals by OAuth error code; any other refusal is invalid_grant. */
const DEVICE_POLL_REFUSALS = new Map<string, DevicePollOutcome | LoginRejection>([
	['authorization_pending', { status: 'pending' }],
	['slow_down', { status: 'slow_down', intervalSeconds: SLOW_DOWN_INTERVAL_SECONDS }],
	['expired_token', 'device_code_expired'],
	['access_denied', 'access_denied'],
])

// Zitadel answers a repeated deactivate or reactivate with these failed_precondition ids; the
// requested state already holds, so the lockout stays idempotent.
const LOGIN_STATE_ALREADY_SET = ['COMMAND-5gunjw0cd7', 'COMMAND-s5qqcz97hf']

// Login UI v2 pages that redeem a returned code. The password/set query is the one the Login UI
// itself registers as Zitadel's reset link template.
const SETUP_LINKS: Record<
	SetupLinkPurpose,
	{
		readonly method: string
		readonly codeField: 'inviteCode' | 'verificationCode'
		readonly page: (input: { subject: string; code: string; organizationId: string }) => string
	}
> = {
	invite: {
		method: 'CreateInviteCode',
		codeField: 'inviteCode',
		page: ({ subject, code }) =>
			`verify?${new URLSearchParams({ userId: subject, code, invite: 'true' }).toString()}`,
	},
	password_reset: {
		method: 'PasswordReset',
		codeField: 'verificationCode',
		page: ({ subject, code, organizationId }) =>
			`password/set?${new URLSearchParams({ code, userId: subject, organization: organizationId }).toString()}`,
	},
}

const Discovery = Schema.fromJsonString(
	Schema.Struct({
		issuer: Schema.String,
		authorization_endpoint: Schema.String,
		token_endpoint: Schema.String,
		jwks_uri: Schema.String,
		device_authorization_endpoint: Schema.String,
		end_session_endpoint: Schema.String,
	}),
)
const OAuthError = Schema.fromJsonString(Schema.Struct({ error: Schema.String }))
const IdTokenReply = Schema.fromJsonString(Schema.Struct({ id_token: Schema.String }))
const AccessTokenReply = Schema.fromJsonString(
	Schema.Struct({ access_token: Schema.String, expires_in: Schema.Finite }),
)
const DeviceAuthorizationReply = Schema.fromJsonString(
	Schema.Struct({
		device_code: Schema.String,
		user_code: Schema.String,
		expires_in: Schema.Finite,
		interval: Schema.optional(Schema.Finite),
	}),
)
const ConnectError = Schema.fromJsonString(Schema.Struct({ code: Schema.String, message: Schema.String }))
const ListUsersReply = Schema.fromJsonString(
	Schema.Struct({ result: Schema.optional(Schema.Array(Schema.Struct({ userId: Schema.String }))) }),
)
const ListSessionsReply = Schema.fromJsonString(
	Schema.Struct({ sessions: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))) }),
)
const AddHumanUserReply = Schema.fromJsonString(Schema.Struct({ userId: Schema.String }))
const SetupCodeReply = Schema.fromJsonString(
	Schema.Struct({ inviteCode: Schema.optional(Schema.String), verificationCode: Schema.optional(Schema.String) }),
)

/** A Zitadel v2 service request body, in Connect JSON. */
type ServiceRequest = Readonly<Record<string, unknown>>

/** A Zitadel v2 list request's paging, in Connect JSON, where a uint64 offset is a string. */
type ListQuery = { readonly offset: string; readonly limit: number }

interface HttpReply {
	readonly status: number
	readonly body: string
}

const unavailable = (cause: unknown) => new IdentityProviderUnavailableError({ cause })

const decode = <A>(schema: Schema.Codec<A, string>, reply: HttpReply) =>
	Schema.decodeEffect(schema)(reply.body).pipe(
		Effect.mapError((cause) => unavailable({ status: reply.status, cause })),
	)

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' }
const formBody = (fields: Record<string, string>) => new URLSearchParams(fields).toString()

const basicAuthorization = (clientId: string, clientSecret: Redacted.Redacted) =>
	`Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(Redacted.value(clientSecret))}`).toString('base64')}`

/**
 * node:http rather than fetch: Node's fetch replaces a caller-set Host header with the URL's
 * authority, which would break the internal URL, while node:http honours it under Node and Bun.
 */
function makeTransport(config: ZitadelConfig) {
	const issuer = new URL(config.issuer)
	const base = config.internalUrl ?? config.issuer
	const forwarded: Record<string, string> = config.internalUrl
		? { Host: issuer.host, 'X-Forwarded-Proto': issuer.protocol.slice(0, -1) }
		: {}
	return (
		method: 'GET' | 'POST',
		path: string,
		headers: Record<string, string> = {},
		body?: string,
	): Promise<HttpReply> =>
		new Promise((resolve, reject) => {
			const url = new URL(`${base}${path}`)
			const send = url.protocol === 'https:' ? httpsRequest : httpRequest
			const request = send(
				url,
				{ method, headers: { Accept: 'application/json', ...forwarded, ...headers } },
				(response: IncomingMessage) => {
					const chunks: Array<Buffer> = []
					response.on('data', (chunk: Buffer) => chunks.push(chunk))
					response.on('end', () =>
						resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
					)
					response.on('error', reject)
				},
			)
			request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error(`${method} ${path} timed out`)))
			request.on('error', reject)
			request.end(body)
		})
}

/**
 * Runs discovery once and fails when Zitadel reports another issuer, which catches a wrong Host
 * header or ExternalDomain/ExternalSecure setup before any login is attempted.
 */
export function makeZitadelIdentityProvider(
	config: ZitadelConfig,
): Effect.Effect<IdentityProvider, IdentityProviderUnavailableError> {
	return Effect.gen(function* () {
		const transport = makeTransport(config)
		const call = (method: 'GET' | 'POST', path: string, headers?: Record<string, string>, body?: string) =>
			Effect.tryPromise({ try: () => transport(method, path, headers, body), catch: unavailable })

		const discoveryReply = yield* call('GET', '/.well-known/openid-configuration')
		if (discoveryReply.status !== 200) return yield* unavailable({ discoveryStatus: discoveryReply.status })
		const discovery = yield* decode(Discovery, discoveryReply)
		if (discovery.issuer !== config.issuer) {
			return yield* unavailable(`discovery reports issuer ${discovery.issuer}, configured ${config.issuer}`)
		}
		const pathOf = (endpoint: string) =>
			endpoint.startsWith(`${config.issuer}/`)
				? Effect.succeed(endpoint.slice(config.issuer.length))
				: Effect.fail(unavailable(`endpoint ${endpoint} is outside the issuer ${config.issuer}`))
		const tokenPath = yield* pathOf(discovery.token_endpoint)
		const jwksPath = yield* pathOf(discovery.jwks_uri)
		const devicePath = yield* pathOf(discovery.device_authorization_endpoint)
		yield* pathOf(discovery.authorization_endpoint)
		yield* pathOf(discovery.end_session_endpoint)

		const jwks = createRemoteJWKSet(new URL(discovery.jwks_uri), {
			cooldownDuration: JWKS_REFETCH_COOLDOWN_MS,
			[customFetch]: async () => {
				const reply = await transport('GET', jwksPath).catch((cause: unknown) => {
					throw unavailable(cause)
				})
				if (reply.status !== 200) throw unavailable({ jwksStatus: reply.status })
				return new Response(reply.body, { status: 200, headers: { 'content-type': 'application/json' } })
			},
		})

		const verifyIdToken = (idToken: string, clientId: string, expectedNonce: string | null) =>
			Effect.gen(function* () {
				const { payload } = yield* Effect.tryPromise({
					try: () =>
						jwtVerify(idToken, jwks, { issuer: config.issuer, audience: clientId, algorithms: ['RS256'] }),
					catch: (cause) =>
						cause instanceof IdentityProviderUnavailableError
							? cause
							: new LoginRejectedError({ reason: 'id_token_invalid' }),
				})
				// `aud` lists every app in the project, so only `azp` pins the token to this client.
				const pinned = payload.azp === clientId && (expectedNonce === null || payload.nonce === expectedNonce)
				if (!pinned || typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
					return yield* new LoginRejectedError({ reason: 'id_token_invalid' })
				}
				// Zitadel only holds the names ensureUser wrote, placeholders included, so names stay in Postgres.
				return {
					subject: payload.sub,
					email: payload.email,
					emailVerified: payload.email_verified === true,
					firstName: null,
					lastName: null,
				} satisfies VerifiedIdentity
			})

		const formCall = (path: string, fields: Record<string, string>, authorization: string | null) =>
			call(
				'POST',
				path,
				authorization ? { ...FORM_HEADERS, Authorization: authorization } : FORM_HEADERS,
				formBody(fields),
			)

		/** HTTP Basic when the client has a secret, else a public client named by client_id. */
		const clientCall = (
			client: BrowserClientKind | DeviceClientKind,
			path: string,
			fields: Record<string, string>,
		) => {
			const { clientId, clientSecret } = config.clients[client]
			return clientSecret
				? formCall(path, fields, basicAuthorization(clientId, clientSecret))
				: formCall(path, { ...fields, client_id: clientId }, null)
		}

		/** The OAuth error code of a token endpoint refusal; a failing Zitadel is unavailability. */
		const oauthErrorOf = (reply: HttpReply) =>
			reply.status >= 400 && reply.status < 500
				? decode(OAuthError, reply).pipe(Effect.map(({ error }) => error))
				: Effect.fail(unavailable({ status: reply.status, body: reply.body.slice(0, 200) }))

		let serviceToken: { readonly value: string; readonly expiresAt: number } | null = null
		const serviceAccountToken = Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			if (serviceToken && now < serviceToken.expiresAt) return serviceToken.value
			const { clientId, clientSecret } = config.serviceAccount
			const reply = yield* formCall(
				tokenPath,
				{ grant_type: 'client_credentials', scope: SERVICE_ACCOUNT_SCOPE },
				basicAuthorization(clientId, clientSecret),
			)
			if (reply.status !== 200) return yield* unavailable({ serviceAccountTokenStatus: reply.status })
			const token = yield* decode(AccessTokenReply, reply)
			serviceToken = {
				value: token.access_token,
				expiresAt: now + token.expires_in * 1000 - SERVICE_TOKEN_EXPIRY_MARGIN_MS,
			}
			return token.access_token
		})

		const v2Service = (service: string) => (method: string, body: ServiceRequest) =>
			Effect.gen(function* () {
				const token = yield* serviceAccountToken
				const reply = yield* call(
					'POST',
					`/${service}/${method}`,
					{ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
					JSON.stringify(body),
				)
				if (reply.status === 401) serviceToken = null
				return reply
			})
		const userService = v2Service('zitadel.user.v2.UserService')
		const sessionService = v2Service('zitadel.session.v2.SessionService')

		const requireOk = (method: string, reply: HttpReply) =>
			reply.status === 200
				? Effect.succeed(reply)
				: Effect.fail(unavailable({ method, status: reply.status, body: reply.body.slice(0, 300) }))

		const connectErrorOf = (reply: HttpReply) =>
			decode(ConnectError, reply).pipe(Effect.orElseSucceed(() => ({ code: 'unknown', message: '' })))

		/** Every page of a v2 list call, read before the caller changes anything it lists. */
		const allPages = <A>(
			page: (query: ListQuery) => Effect.Effect<ReadonlyArray<A>, IdentityProviderUnavailableError>,
		) =>
			Effect.gen(function* () {
				const items: Array<A> = []
				for (;;) {
					const batch = yield* page({ offset: String(items.length), limit: PAGE_SIZE })
					items.push(...batch)
					if (batch.length < PAGE_SIZE) return items
				}
			})

		const listCall = <A>(
			service: (
				method: string,
				body: ServiceRequest,
			) => Effect.Effect<HttpReply, IdentityProviderUnavailableError>,
			method: string,
			body: ServiceRequest,
			schema: Schema.Codec<A, string>,
		) =>
			service(method, body).pipe(
				Effect.flatMap((reply) => requireOk(method, reply)),
				Effect.flatMap((reply) => decode(schema, reply)),
			)

		const findSubjectByEmail = (email: string) =>
			userService('ListUsers', {
				queries: [
					{ organizationIdQuery: { organizationId: config.organizationId } },
					{ emailQuery: { emailAddress: email, method: 'TEXT_QUERY_METHOD_EQUALS_IGNORE_CASE' } },
				],
			}).pipe(
				Effect.flatMap((reply) => requireOk('ListUsers', reply)),
				Effect.flatMap((reply) => decode(ListUsersReply, reply)),
				Effect.map(({ result }) => result?.[0]?.userId ?? null),
			)

		return {
			authorizationUrl: ({ client, redirectUri, codeChallenge, state, nonce }) =>
				`${discovery.authorization_endpoint}?${new URLSearchParams({
					response_type: 'code',
					client_id: config.clients[client].clientId,
					redirect_uri: redirectUri,
					scope: LOGIN_SCOPE,
					state,
					nonce,
					code_challenge: codeChallenge,
					code_challenge_method: 'S256',
				}).toString()}`,

			// Never retried: a failed redemption does not consume the code, so a retry could replay it.
			redeemAuthorizationCode: ({ client, redirectUri, code, codeVerifier, expectedNonce }) =>
				Effect.gen(function* () {
					const reply = yield* clientCall(client, tokenPath, {
						grant_type: 'authorization_code',
						code,
						redirect_uri: redirectUri,
						code_verifier: codeVerifier,
					})
					if (reply.status !== 200) {
						yield* oauthErrorOf(reply)
						return yield* new LoginRejectedError({ reason: 'invalid_grant' })
					}
					// Zitadel's access token is discarded: the API issues its own session.
					const { id_token } = yield* decode(IdTokenReply, reply)
					return yield* verifyIdToken(id_token, config.clients[client].clientId, expectedNonce)
				}),

			startDeviceAuthorization: (client) =>
				Effect.gen(function* () {
					const reply = yield* clientCall(client, devicePath, { scope: LOGIN_SCOPE })
					if (reply.status !== 200) return yield* unavailable({ deviceAuthorizationStatus: reply.status })
					const device = yield* decode(DeviceAuthorizationReply, reply)
					const now = yield* Clock.currentTimeMillis
					return {
						deviceCode: device.device_code,
						userCode: device.user_code,
						// Zitadel's verification_uri points at the v1 login; the v2 page serves the same code.
						verificationUriComplete: `${config.issuer}/ui/v2/login/device?${new URLSearchParams({ user_code: device.user_code }).toString()}`,
						intervalSeconds: device.interval ?? 5,
						expiresAt: now + device.expires_in * 1000,
					}
				}),

			pollDeviceAuthorization: ({ client, deviceCode }) =>
				Effect.gen(function* () {
					const reply = yield* clientCall(client, tokenPath, {
						grant_type: DEVICE_CODE_GRANT,
						device_code: deviceCode,
					})
					if (reply.status === 200) {
						const { id_token } = yield* decode(IdTokenReply, reply)
						const identity = yield* verifyIdToken(id_token, config.clients[client].clientId, null)
						return { status: 'complete', identity } satisfies DevicePollOutcome
					}
					const outcome = DEVICE_POLL_REFUSALS.get(yield* oauthErrorOf(reply)) ?? 'invalid_grant'
					if (typeof outcome === 'string') return yield* new LoginRejectedError({ reason: outcome })
					return outcome
				}),

			logoutUrl: ({ postLogoutRedirectUri }) =>
				postLogoutRedirectUri === null
					? discovery.end_session_endpoint
					: `${discovery.end_session_endpoint}?${new URLSearchParams({
							client_id: config.clients.web.clientId,
							post_logout_redirect_uri: postLogoutRedirectUri,
						}).toString()}`,

			ensureUser: ({ email, firstName, lastName }) =>
				Effect.gen(function* () {
					const existing = yield* findSubjectByEmail(email)
					if (existing) return { subject: existing }
					// Zitadel requires both names; the email local part stands in for a missing one.
					const localPart = email.split('@')[0] || email
					const reply = yield* userService('AddHumanUser', {
						organization: { orgId: config.organizationId },
						username: email,
						profile: { givenName: firstName || localPart, familyName: lastName || localPart },
						email: { email, isVerified: true },
					})
					if (reply.status === 200) return { subject: (yield* decode(AddHumanUserReply, reply)).userId }
					// A concurrent ensureUser for the same person won the race; its user is the answer.
					const raced =
						(yield* connectErrorOf(reply)).code === 'already_exists'
							? yield* findSubjectByEmail(email)
							: null
					if (raced) return { subject: raced }
					return yield* unavailable({
						method: 'AddHumanUser',
						status: reply.status,
						body: reply.body.slice(0, 300),
					})
				}),

			createSetupLink: ({ subject, purpose }) =>
				Effect.gen(function* () {
					const link = SETUP_LINKS[purpose]
					const reply = yield* requireOk(
						link.method,
						yield* userService(link.method, { userId: subject, returnCode: {} }),
					)
					const code = (yield* decode(SetupCodeReply, reply))[link.codeField]
					if (!code) return yield* unavailable({ method: link.method, missing: link.codeField })
					const page = link.page({ subject, code, organizationId: config.organizationId })
					return { url: `${config.issuer}/ui/v2/login/${page}` }
				}),

			endAllSessions: Effect.gen(function* () {
				const subjects = yield* allPages((query) =>
					listCall(
						userService,
						'ListUsers',
						{ query, queries: [{ organizationIdQuery: { organizationId: config.organizationId } }] },
						ListUsersReply,
					).pipe(Effect.map(({ result }) => (result ?? []).map(({ userId }) => userId))),
				)
				let ended = 0
				for (const subject of subjects) {
					const sessionIds = yield* allPages((query) =>
						listCall(
							sessionService,
							'ListSessions',
							{ query, queries: [{ userIdQuery: { id: subject } }] },
							ListSessionsReply,
						).pipe(Effect.map(({ sessions }) => (sessions ?? []).map(({ id }) => id))),
					)
					for (const sessionId of sessionIds) {
						yield* requireOk('DeleteSession', yield* sessionService('DeleteSession', { sessionId }))
					}
					ended += sessionIds.length
				}
				return ended
			}),

			setLoginEnabled: (subject, enabled) =>
				Effect.gen(function* () {
					const method = enabled ? 'ReactivateUser' : 'DeactivateUser'
					const reply = yield* userService(method, { userId: subject })
					if (reply.status === 200) return
					const { message } = yield* connectErrorOf(reply)
					if (LOGIN_STATE_ALREADY_SET.some((id) => message.includes(id))) return
					return yield* unavailable({ method, status: reply.status, body: reply.body.slice(0, 300) })
				}),
		} satisfies IdentityProvider
	})
}
