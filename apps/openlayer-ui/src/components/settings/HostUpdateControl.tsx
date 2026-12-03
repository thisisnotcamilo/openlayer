import { Badge } from '@openlayer/ui/components/badge'
import { Button } from '@openlayer/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@openlayer/ui/components/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import { useState } from 'react'

import type { HostUpdateState } from '@/lib/host-update'

import { HostUpdateConfirmDialog } from './HostUpdateConfirmDialog'

type HostUpdateControlProps = {
	updateState: HostUpdateState
	updatable: boolean
	targetDaemonVersion: string | null
	updateError: string | null
	isRequesting: boolean
	activeSessionCount: number
	oldSelfUpdater: boolean
	onRequestUpdate: () => void
}

export function HostUpdateControl({
	updateState,
	updatable,
	targetDaemonVersion,
	updateError,
	isRequesting,
	activeSessionCount,
	oldSelfUpdater,
	onRequestUpdate,
}: HostUpdateControlProps) {
	const [confirmOpen, setConfirmOpen] = useState(false)

	const requestUpdate = () => {
		if (activeSessionCount > 0 || oldSelfUpdater) setConfirmOpen(true)
		else onRequestUpdate()
	}

	const confirmDialog = targetDaemonVersion && (
		<HostUpdateConfirmDialog
			open={confirmOpen}
			targetDaemonVersion={targetDaemonVersion}
			activeSessionCount={activeSessionCount}
			oldSelfUpdater={oldSelfUpdater}
			onOpenChange={setConfirmOpen}
			onConfirm={onRequestUpdate}
		/>
	)

	if (updateState === 'requested' || updateState === 'installing') {
		return <span className="text-xs text-muted-foreground">Updating…</span>
	}

	if (updateState === 'failed') {
		return (
			<div className="flex items-center gap-2">
				<Tooltip>
					<TooltipTrigger asChild>
						<span className="text-xs font-medium text-red-600">Update failed</span>
					</TooltipTrigger>
					<TooltipContent className="max-w-xs break-words">
						{updateError ?? 'The daemon gave no reason.'}
					</TooltipContent>
				</Tooltip>
				{updatable && targetDaemonVersion && (
					<Button variant="outline" size="sm" className="h-7" disabled={isRequesting} onClick={requestUpdate}>
						Retry
					</Button>
				)}
				{confirmDialog}
			</div>
		)
	}

	if (updateState !== 'outdated') return null

	if (updatable && targetDaemonVersion) {
		return (
			<>
				<Button variant="outline" size="sm" className="h-7" disabled={isRequesting} onClick={requestUpdate}>
					Update to {targetDaemonVersion}
				</Button>
				{confirmDialog}
			</>
		)
	}

	return (
		<Popover>
			<PopoverTrigger asChild>
				<Badge variant="outline" className="cursor-pointer">
					Outdated
				</Badge>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-80">
				<p className="text-xs text-muted-foreground">
					openlayer can't update this daemon. Ask your admin for an openlayer CLI built for this server,
					install it on the host, then start the daemon again.
				</p>
			</PopoverContent>
		</Popover>
	)
}
