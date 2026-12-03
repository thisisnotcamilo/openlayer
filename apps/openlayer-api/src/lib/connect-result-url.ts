import type { OpenlayerClient } from '@openlayer/openlayer-api-contract/types/client'

import { requireEnvironment } from './environment'

export type ConnectResultProvider = 'linear'

export type ConnectResultStatus = 'connected' | 'access_denied' | 'auth_failed' | 'invalid_link' | 'unavailable'

// The consent screen opens in a browser even for the desktop app, so every client lands on the web app's result screen.
export function buildConnectResultUrl(input: {
	provider: ConnectResultProvider
	client: OpenlayerClient
	status: ConnectResultStatus
}): string {
	const url = new URL(`/connect/${input.provider}`, requireEnvironment('APP_ORIGIN'))
	url.searchParams.set('status', input.status)
	url.searchParams.set('client', input.client)
	return url.toString()
}
