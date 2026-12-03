import { useMutation } from '@tanstack/react-query'

import { useOpenlayerApi } from '@/orpc/client'

export function useRevokeHost() {
	const { client } = useOpenlayerApi()

	return useMutation({
		retry: false,
		// The settings surface owns error copy.
		mutationFn: (params: { hostId: string }) =>
			client.auth.daemon.hosts.revoke(params, { context: { silent: true } }),
	})
}
