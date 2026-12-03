import type { ProviderLoginStatus } from '@openlayer/db/tables/provider-login-requests'
import { DAEMON_CLI_VERSION_FLOOR } from '@openlayer/openlayer-api-contract/daemon/version-floor'

import type { ProviderSignInHost, ProviderSignInRequest } from './ProviderSignInCard'

// Only in-app sign-ins are recorded, so a host signed in from the terminal has no request; no request claims nothing.
const STATUS_LABELS: Record<ProviderLoginStatus | 'noRequest', string | null> = {
	noRequest: null,
	requested: 'Starting',
	awaiting_approval: 'Waiting for you',
	succeeded: 'Signed in',
	failed: null,
	cancelled: null,
}

export function providerSignInStatusLabel(request: ProviderSignInRequest | null): string | null {
	return STATUS_LABELS[request?.status ?? 'noRequest']
}

export function hostBlockedMessage(host: Exclude<ProviderSignInHost, { state: 'ready' }>): string {
	if (host.state === 'offline') return 'Start the daemon on this host to sign in from here.'
	const from = host.daemonVersion === null ? '' : ` from ${host.daemonVersion}`
	return `Update the openlayer CLI${from} to ${DAEMON_CLI_VERSION_FLOOR} or later.`
}
