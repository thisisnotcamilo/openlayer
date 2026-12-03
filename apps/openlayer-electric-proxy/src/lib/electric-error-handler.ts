import { inspect } from 'node:util'

/**
 * Redact sensitive params from the Electric URL for logging
 */
export function redactUrl(url: URL): string {
	const redacted = new URL(url.toString())
	if (redacted.searchParams.has('secret')) {
		redacted.searchParams.set('secret', '[REDACTED]')
	}
	return redacted.toString()
}

/**
 * Upstream client errors repeat the request URL, secret included, in their message, stack and
 * causes, so they are logged only as this text with the secret value removed.
 */
export function describeUpstreamFailure(failure: unknown, url: URL): string {
	const text = inspect(failure, { depth: 4, breakLength: Number.POSITIVE_INFINITY })
	const secret = url.searchParams.get('secret')
	return secret ? text.replaceAll(secret, '[REDACTED]') : text
}
