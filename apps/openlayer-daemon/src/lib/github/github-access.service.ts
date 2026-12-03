import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { Context, Effect, Layer, Ref } from 'effect'

import { classifyGhOutcome, classifyGithubRest, type GhExecOutcome, type GithubVerdict } from './classify'
import { type GithubAccessError, GithubAuthError, GithubRequestError, GithubUnavailableError } from './github.errors'
import type { GithubViewer } from './github.types'

const execFileAsync = promisify(execFile)

const GITHUB_TIMEOUT_MS = 10_000
const GH_MAX_BUFFER = 16 * 1024 * 1024

const GITHUB_REST_URL = 'https://api.github.com'

// `GH_TOKEN` wins over `GITHUB_TOKEN`, matching the gh CLI's own precedence.
export function getGithubToken(): string | undefined {
	for (const key of ['GH_TOKEN', 'GITHUB_TOKEN'] as const) {
		const value = process.env[key]?.trim()
		if (value) return value
	}
	return undefined
}

export class GhCliExecutor extends Context.Service<
	GhCliExecutor,
	{
		exec: (args: { args: string[]; cwd?: string }) => Effect.Effect<GhExecOutcome>
	}
>()('GhCliExecutor') {}

const GhCliExecutorLive = Layer.succeed(GhCliExecutor, {
	exec: ({ args, cwd }) =>
		Effect.promise(() =>
			execFileAsync('gh', args, {
				cwd,
				timeout: GITHUB_TIMEOUT_MS,
				maxBuffer: GH_MAX_BUFFER,
				encoding: 'utf8',
			}).then(
				({ stdout }): GhExecOutcome => ({ stdout }),
				(execError: unknown): GhExecOutcome => ({ execError }),
			),
		).pipe(Effect.withSpan('github.gh_exec', { attributes: { 'gh.args': args.join(' ') } })),
})

export class GithubTransport extends Context.Service<
	GithubTransport,
	{
		request: (args: {
			url: string
			method: 'GET' | 'POST'
			token: string
			body?: string
		}) => Effect.Effect<{ status: number; body: string } | undefined>
	}
>()('GithubTransport') {}

const GithubTransportLive = Layer.succeed(GithubTransport, {
	request: ({ url, method, token, body }) =>
		Effect.promise(() => {
			const headers: {
				authorization: string
				accept: string
				'user-agent': string
				'content-type'?: string
			} = {
				authorization: `Bearer ${token}`,
				accept: 'application/vnd.github+json',
				'user-agent': 'openlayer-daemon',
			}
			if (body !== undefined) headers['content-type'] = 'application/json'
			return fetch(url, {
				method,
				headers,
				body,
				signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
			}).then(
				async (res) => ({ status: res.status, body: await res.text() }),
				() => undefined,
			)
		}).pipe(Effect.withSpan('github.http_request', { attributes: { 'http.method': method, 'http.url': url } })),
})

export interface GithubAccessService {
	isAvailable: Effect.Effect<boolean>
	isAuthBroken: Effect.Effect<boolean>
	resetAuthLatches: Effect.Effect<void>
	// REST `/user` returns `email: null` when the token lacks the email scope, whereas a
	// GraphQL `email` selection fails the entire query.
	fetchViewer: () => Effect.Effect<GithubViewer, GithubAccessError>
}

// gh reads the same env token itself, so the token backend engages only when the gh binary is missing.
export class GithubAccess extends Context.Service<GithubAccess, GithubAccessService>()('GithubAccess') {}

const makeGithubAccess = Effect.gen(function* () {
	const ghExec = yield* GhCliExecutor
	const transport = yield* GithubTransport

	const ghAvailableCache = yield* Ref.make<boolean | undefined>(undefined)
	const ghAuthBroken = yield* Ref.make(false)
	const tokenAuthBroken = yield* Ref.make(false)

	const isGhAvailable = Effect.gen(function* () {
		const cached = yield* Ref.get(ghAvailableCache)
		if (cached !== undefined) return cached
		const outcome = yield* ghExec.exec({ args: ['--version'] })
		const available = 'stdout' in outcome
		yield* Ref.set(ghAvailableCache, available)
		return available
	})

	const applyVerdict = <T>(
		operation: string,
		backend: 'gh' | 'token',
		latch: Ref.Ref<boolean>,
		verdict: GithubVerdict<T>,
	): Effect.Effect<T, GithubAuthError | GithubRequestError> =>
		Effect.gen(function* () {
			if (verdict.kind === 'ok') return verdict.data
			if (verdict.kind === 'unauthenticated') {
				yield* Ref.set(latch, true)
				yield* Effect.logWarning('GitHub auth latch tripped; skipping GitHub calls until next probe').pipe(
					Effect.annotateLogs({ operation, backend }),
				)
				return yield* Effect.fail(new GithubAuthError({ operation, backend }))
			}
			return yield* Effect.fail(new GithubRequestError({ operation, backend }))
		})

	const ghJson = <T>(operation: string, args: string[], cwd?: string) =>
		Effect.gen(function* () {
			if (yield* Ref.get(ghAuthBroken)) {
				return yield* Effect.fail(new GithubAuthError({ operation, backend: 'gh' }))
			}
			const outcome = yield* ghExec.exec({ args, cwd })
			return yield* applyVerdict(operation, 'gh', ghAuthBroken, classifyGhOutcome<T>(outcome))
		})

	const tokenRequest = <T>(
		operation: string,
		request: { url: string; method: 'GET' | 'POST'; body?: string },
		classify: (input: { status: number; body: string }) => GithubVerdict<T>,
	) =>
		Effect.gen(function* () {
			if (yield* Ref.get(tokenAuthBroken)) {
				return yield* Effect.fail(new GithubAuthError({ operation, backend: 'token' }))
			}
			const token = getGithubToken()
			if (token === undefined) {
				return yield* Effect.fail(new GithubUnavailableError({ operation }))
			}
			const response = yield* transport.request({ ...request, token })
			if (response === undefined) {
				return yield* Effect.fail(new GithubRequestError({ operation, backend: 'token' }))
			}
			return yield* applyVerdict(operation, 'token', tokenAuthBroken, classify(response))
		})

	const tokenRest = <T>(operation: string, path: string) =>
		tokenRequest<T>(operation, { url: `${GITHUB_REST_URL}${path}`, method: 'GET' }, classifyGithubRest)

	const withBackend = <T, E>(
		operation: string,
		ghPath: () => Effect.Effect<T, E>,
		tokenPath: () => Effect.Effect<T, E>,
	): Effect.Effect<T, E | GithubUnavailableError> =>
		Effect.gen(function* () {
			if (yield* isGhAvailable) return yield* ghPath()
			if (getGithubToken() !== undefined) return yield* tokenPath()
			return yield* Effect.fail(new GithubUnavailableError({ operation }))
		}).pipe(Effect.withSpan(`github.${operation}`))

	return {
		isAvailable: Effect.gen(function* () {
			if (yield* isGhAvailable) return true
			return getGithubToken() !== undefined
		}),

		isAuthBroken: Effect.gen(function* () {
			if (yield* Ref.get(ghAuthBroken)) return true
			return yield* Ref.get(tokenAuthBroken)
		}),

		resetAuthLatches: Effect.gen(function* () {
			yield* Ref.set(ghAuthBroken, false)
			yield* Ref.set(tokenAuthBroken, false)
		}),

		fetchViewer: () =>
			withBackend(
				'fetch_viewer',
				() => ghJson<GithubViewer>('fetch_viewer', ['api', 'user']),
				() => tokenRest<GithubViewer>('fetch_viewer', '/user'),
			),
	} satisfies GithubAccessService
})

export const GithubAccessBase = Layer.effect(GithubAccess, makeGithubAccess)

export const GithubAccessLive = GithubAccessBase.pipe(
	Layer.provide(Layer.mergeAll(GhCliExecutorLive, GithubTransportLive)),
)
