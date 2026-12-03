export type OAuthClientCredentials = { clientId: string; clientSecret: string }

export class IntegrationNotConfiguredError extends Error {
	constructor(integration: string) {
		super(`${integration} is not configured on this server`)
		this.name = 'IntegrationNotConfiguredError'
	}
}

export function readOAuthClientCredentials(prefix: string): OAuthClientCredentials | null {
	const clientId = process.env[`${prefix}_CLIENT_ID`]
	if (!clientId) return null
	const clientSecret = process.env[`${prefix}_CLIENT_SECRET`]
	if (!clientSecret) throw new Error(`Missing required environment variable: ${prefix}_CLIENT_SECRET`)
	return { clientId, clientSecret }
}
