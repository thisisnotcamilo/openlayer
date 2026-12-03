// The real oRPC OpenAPI handler over the real contract, with in-memory procedures. A browser's cookie
// jar is modeled by `cookie`: it is sent, and filled by a login, only on a credentialed request.

import { createHash } from 'node:crypto'

import { OpenlayerApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import { OpenAPIHandler } from '@orpc/openapi/fetch'
import { implement } from '@orpc/server'

export const API_URL = 'https://api.openlayer.test'
type Role = 'admin' | 'member'

function meAs(role: Role) {
	return {
		user: {
			id: 'user_01',
			email: 'ada@openlayer.test',
			firstName: 'Ada',
			lastName: 'Lovelace',
			profilePictureUrl: null,
			displayName: 'Ada Lovelace',
		},
		role,
		administers: role === 'admin',
	}
}

type ScriptedDevicePoll =
	| { status: 'pending' }
	| { status: 'slow_down'; intervalSeconds: number }
	| { status: 'complete' }
	| { status: 'rejected'; reason: string }
	| { status: 'unavailable' }

export function createFakeApi() {
	const os = implement(OpenlayerApiContract).$context<{ request: Request }>()
	const sessions = new Map<string, Role>()
	let issued = 0
	let codeChallenge: string | null = null

	const fake = {
		/** Request paths, in order. */
		calls: [] as string[],
		/** The redirect URI of each auth.login.begin, in order. */
		begunRedirectUris: [] as string[],
		cookie: null as string | null,
		loginRejection: null as string | null,
		devicePolls: [] as ScriptedDevicePoll[],
		deviceBeganAt: 0,
		devicePolledAt: [] as number[],
		issueSession(role: Role = 'admin'): string {
			issued += 1
			const token = `ols_test_${issued}`
			sessions.set(token, role)
			return token
		},
		revoke(token: string) {
			sessions.delete(token)
		},
		fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const request = new Request(input, init)
			const url = new URL(request.url)
			if (url.origin !== API_URL) throw new Error(`unexpected origin ${url.origin}`)
			fake.calls.push(url.pathname)
			const { response } = await handler.handle(request, { prefix: '/rpc/api/v1', context: { request } })
			return response ?? new Response(null, { status: 404 })
		},
	}

	const sessionOf = (request: Request): string | null => {
		const bearer = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? null
		const token = bearer ?? (request.credentials === 'include' ? fake.cookie : null)
		return token !== null && sessions.has(token) ? token : null
	}

	const grant = (client: string, request: Request) => {
		const token = fake.issueSession()
		const cookieClient = client === 'web'
		if (cookieClient && request.credentials === 'include') fake.cookie = token
		return {
			session: cookieClient ? null : token,
			idleExpiresAt: Date.now() + 86_400_000,
			expiresAt: Date.now() + 604_800_000,
			me: meAs('admin'),
		}
	}

	const router = {
		auth: {
			login: {
				begin: os.auth.login.begin.handler(({ input }) => {
					codeChallenge = input.codeChallenge
					fake.begunRedirectUris.push(input.redirectUri)
					return {
						authorizeUrl: `https://idp.openlayer.test/authorize?${new URLSearchParams({ state: input.state })}`,
					}
				}),
				complete: os.auth.login.complete.handler(({ input, context, errors }) => {
					if (fake.loginRejection !== null)
						throw errors.LOGIN_REJECTED({ data: { reason: fake.loginRejection } })
					// The provider redeems a code only with the PKCE verifier and the redirect URI it was issued for.
					const challenge = createHash('sha256').update(input.codeVerifier).digest('base64url')
					if (challenge !== codeChallenge || input.redirectUri !== fake.begunRedirectUris.at(-1))
						throw errors.LOGIN_REJECTED({ data: { reason: 'invalid_grant' } })
					return grant(input.client, context.request)
				}),
			},
			device: {
				begin: os.auth.device.begin.handler(() => {
					fake.deviceBeganAt = Date.now()
					return {
						deviceCode: 'device-code-1',
						userCode: 'WXYZ-1234',
						verificationUriComplete: 'https://idp.openlayer.test/ui/v2/login/device?user_code=WXYZ-1234',
						intervalSeconds: 5,
						expiresAt: Date.now() + 600_000,
					}
				}),
				poll: os.auth.device.poll.handler(({ input, context, errors }) => {
					fake.devicePolledAt.push(Date.now())
					const next = fake.devicePolls.shift() ?? { status: 'pending' }
					if (next.status === 'rejected') throw errors.LOGIN_REJECTED({ data: { reason: next.reason } })
					if (next.status === 'unavailable') throw errors.IDENTITY_PROVIDER_UNAVAILABLE()
					if (next.status === 'complete')
						return { status: 'complete', result: grant(input.client, context.request) }
					return next
				}),
			},
			session: {
				me: os.auth.session.me.handler(({ context, errors }) => {
					const token = sessionOf(context.request)
					if (token === null) throw errors.UNAUTHORIZED()
					return meAs(sessions.get(token) ?? 'member')
				}),
				end: os.auth.session.end.handler(({ input, context, errors }) => {
					const token = sessionOf(context.request)
					if (token === null) throw errors.UNAUTHORIZED()
					sessions.delete(token)
					if (fake.cookie === token) fake.cookie = null
					const query =
						input.postLogoutRedirectUri === null
							? ''
							: `?${new URLSearchParams({ post_logout_redirect_uri: input.postLogoutRedirectUri })}`
					return { identityProviderLogoutUrl: `https://idp.openlayer.test/logout${query}` }
				}),
			},
		},
	}
	const handler = new OpenAPIHandler(router)

	return fake
}

export type FakeApi = ReturnType<typeof createFakeApi>
