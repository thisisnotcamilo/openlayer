// gh silently falls back to unauthenticated requests when the token is missing or expired
// (https://github.com/cli/cli/issues/13317), which surface as a hard 401. "To get started with
// GitHub CLI" is gh's local no-credentials failure. Rate limits stay out: an authenticated caller
// can hit them too, so they are transient.
const AUTH_FAILURE_REGEX = /HTTP 401|Requires authentication|To get started with GitHub CLI/i

const RATE_LIMIT_REGEX = /API rate limit exceeded|secondary rate limit/i

export function isGhAuthFailureMessage(text: string): boolean {
	return AUTH_FAILURE_REGEX.test(text)
}

export function isGhRateLimitMessage(text: string): boolean {
	return RATE_LIMIT_REGEX.test(text)
}

export type GithubVerdict<T> = { kind: 'ok'; data: T } | { kind: 'unauthenticated' } | { kind: 'error' }

export type GhExecOutcome = { stdout: string } | { execError: unknown }

function authFailureInError(error: unknown): boolean {
	if (error && typeof error === 'object') {
		const e = error as { stderr?: unknown; stdout?: unknown; message?: unknown }
		for (const stream of [e.stderr, e.stdout, e.message]) {
			if (typeof stream === 'string' && isGhAuthFailureMessage(stream)) return true
		}
	}
	return false
}

function messageInJson(data: unknown): string | undefined {
	if (data && typeof data === 'object' && 'message' in data) {
		const msg = (data as { message: unknown }).message
		return typeof msg === 'string' ? msg : undefined
	}
	return undefined
}

export function classifyGhOutcome<T>(outcome: GhExecOutcome): GithubVerdict<T> {
	if ('stdout' in outcome) {
		let data: T
		try {
			data = JSON.parse(outcome.stdout) as T
		} catch {
			return { kind: 'error' }
		}
		const message = messageInJson(data)
		if (message !== undefined && isGhAuthFailureMessage(message)) {
			return { kind: 'unauthenticated' }
		}
		if (message !== undefined && isGhRateLimitMessage(message)) {
			return { kind: 'error' }
		}
		return { kind: 'ok', data }
	}
	if (authFailureInError(outcome.execError)) {
		return { kind: 'unauthenticated' }
	}
	return { kind: 'error' }
}

interface GraphqlEnvelope<T> {
	data?: T
	errors?: Array<{ type?: unknown; message?: unknown }>
}

export function classifyGithubResponse<T>(input: { status: number; body: string }): GithubVerdict<T> {
	const { status, body } = input

	if (status === 401 || isGhAuthFailureMessage(body)) {
		return { kind: 'unauthenticated' }
	}
	if (status === 403 || status === 429 || isGhRateLimitMessage(body)) {
		return { kind: 'error' }
	}
	if (status < 200 || status >= 300) {
		return { kind: 'error' }
	}

	let envelope: GraphqlEnvelope<T>
	try {
		envelope = JSON.parse(body) as GraphqlEnvelope<T>
	} catch {
		return { kind: 'error' }
	}

	if (envelope.errors && envelope.errors.length > 0) {
		// GraphQL can return 200 with an auth error in the errors array.
		const text = envelope.errors.map((e) => (typeof e?.message === 'string' ? e.message : '')).join(' ')
		if (isGhAuthFailureMessage(text) || /bad credentials/i.test(text)) {
			return { kind: 'unauthenticated' }
		}
		return { kind: 'error' }
	}

	if (envelope.data === undefined || envelope.data === null) {
		return { kind: 'error' }
	}
	return { kind: 'ok', data: envelope.data }
}

export function classifyGithubRest<T>(input: { status: number; body: string }): GithubVerdict<T> {
	const { status, body } = input

	if (status === 401) {
		return { kind: 'unauthenticated' }
	}
	if (status === 403 || status === 429) {
		return { kind: 'error' }
	}
	if (status < 200 || status >= 300) {
		return { kind: 'error' }
	}

	try {
		return { kind: 'ok', data: JSON.parse(body) as T }
	} catch {
		return { kind: 'error' }
	}
}
