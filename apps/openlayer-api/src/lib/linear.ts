import { requireEnvironment } from './environment'

// The API owns the redirect URI; the browser never supplies it. The override covers environments
// whose API origin differs from the URI registered with Linear.
export function getLinearOAuthRedirectUrl(): string {
	const override = process.env.LINEAR_OAUTH_REDIRECT_URL
	if (override) return override

	const apiOrigin = requireEnvironment(
		'OPENLAYER_API_ORIGIN',
		process.env.VITE_PUBLIC_OPENLAYER_API_ORIGIN ?? 'http://localhost:8700',
	)
	const url = new URL(apiOrigin)
	url.pathname = '/integrations/linear/callback'
	url.search = ''
	url.hash = ''
	return url.toString()
}
