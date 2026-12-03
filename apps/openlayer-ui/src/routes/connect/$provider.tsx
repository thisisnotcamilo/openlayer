import { OPENLAYER_CLIENTS } from '@openlayer/openlayer-api-contract/types/client'
import { Card } from '@openlayer/ui/components/card'
import { createFileRoute } from '@tanstack/react-router'
import z from 'zod/v4'

import {
	CONNECT_RESULT_PROVIDERS,
	CONNECT_RESULT_STATUSES,
	ConnectResultView,
	type ConnectResultProvider,
} from '@/components/connect/ConnectResultView'
import { getDeepLinkScheme } from '@/domains/deep-links/handler'

// This screen ends an OAuth round trip, so a bad search value falls back instead of stranding the user.
const connectSearchSchema = z.object({
	status: z.enum(CONNECT_RESULT_STATUSES).catch('unavailable'),
	client: z.enum(OPENLAYER_CLIENTS).catch('ui'),
})

export const Route = createFileRoute('/connect/$provider')({
	component: ConnectResultPage,
	validateSearch: connectSearchSchema,
})

function isConnectProvider(value: string): value is ConnectResultProvider {
	return (CONNECT_RESULT_PROVIDERS as readonly string[]).includes(value)
}

function ConnectResultPage() {
	const { provider } = Route.useParams()
	const { status, client } = Route.useSearch()

	if (!isConnectProvider(provider)) {
		return (
			<div className="flex min-h-dvh items-center justify-center p-6">
				<Card className="w-full max-w-md border-border bg-background p-8 text-center shadow-none">
					<h2 className="mb-2 font-mono uppercase tracking-wider">Unknown integration</h2>
					<p className="text-sm leading-relaxed text-muted-foreground">
						There is no "{provider}" integration to connect.
					</p>
				</Card>
			</div>
		)
	}

	return (
		<ConnectResultView
			provider={provider}
			status={status}
			client={client}
			// The desktop app stayed on the user's in-progress form, so focus it without routing.
			onBackToApp={() => {
				window.location.href = `${getDeepLinkScheme()}://focus`
			}}
		/>
	)
}
