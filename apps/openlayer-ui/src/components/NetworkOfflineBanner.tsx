import { WifiOff } from 'lucide-react'

import { useNetworkStatus } from '@/hooks/useNetworkStatus'

export function NetworkOfflineBanner() {
	const networkStatus = useNetworkStatus()

	if (networkStatus !== 'offline') {
		return null
	}

	return (
		<div
			role="alert"
			className="flex items-center gap-2 px-4 py-2 bg-destructive/10 border-b border-destructive/20 text-destructive text-sm"
		>
			<WifiOff className="h-4 w-4 shrink-0" />
			<span>Network offline: sync is unavailable and will resume when your connection is online.</span>
		</div>
	)
}
