import type { ProviderLoginProvider, ProviderLoginStatus } from '@openlayer/db/tables/provider-login-requests'

export interface ProviderLoginPatch {
	readonly status?: ProviderLoginStatus
	readonly url?: string
	readonly userCode?: string
	readonly error?: string | null
	readonly accountLabel?: string
	readonly clearSubmittedCode?: boolean
}

export interface ProviderLoginDriverContext {
	readonly requestId: string
	readonly provider: ProviderLoginProvider
	readonly signal: AbortSignal
	readonly update: (patch: ProviderLoginPatch) => Promise<void>
}

export interface ProviderLoginDriverResult {
	readonly accountLabel: string
}

export interface ProviderLoginDriver {
	readonly start: (context: ProviderLoginDriverContext) => Promise<ProviderLoginDriverResult>
	readonly submitCode?: (code: string) => void
}

export class ProviderLoginAborted extends Error {
	constructor(readonly reason: 'cancelled' | 'timed_out') {
		super(`Provider login ${reason}`)
		this.name = 'ProviderLoginAborted'
	}
}
