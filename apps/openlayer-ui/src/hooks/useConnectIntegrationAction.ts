import { toast } from 'sonner'

import { openExternal } from '@/lib/url-opener'
import { isTauri } from '@/lib/utils'
import { useOpenlayerApi } from '@/orpc/client'

export type ConnectableIntegration = 'linear' | 'github'

export type ConnectIntegrationOutcome = 'already-connected' | 'started' | 'failed'

const INTEGRATION_NAMES: Record<ConnectableIntegration, string> = {
	linear: 'Linear',
	github: 'GitHub',
}

/**
 * Linear first re-checks the server settings so a stale local store
 * does not restart OAuth for an already connected provider.
 */
export function useConnectIntegrationAction() {
	const { client } = useOpenlayerApi()

	return async (provider: ConnectableIntegration): Promise<ConnectIntegrationOutcome> => {
		try {
			if (provider === 'linear') {
				const latest = await client.auth.user.settings.get({}, { context: { silent: true } })
				if (latest.effective.linearEnabled && latest.linearNeedsReauth !== true) return 'already-connected'
			}
			const returnClient = isTauri() ? 'native' : 'ui'
			const { url } =
				provider === 'linear'
					? await client.integrations.linear.createInstallUrl({ client: returnClient })
					: await client.integrations.github.createInstallUrl({})
			await openExternal(url)
			return 'started'
		} catch {
			toast.error(`Could not start the ${INTEGRATION_NAMES[provider]} connection. Open settings to try again.`)
			return 'failed'
		}
	}
}
