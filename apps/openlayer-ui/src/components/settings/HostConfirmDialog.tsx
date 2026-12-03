import { useHotkeys } from '@humanlayer/react-hotkeys-hook'
import { Button } from '@openlayer/ui/components/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@openlayer/ui/components/dialog'
import { KeyboardShortcut } from '@openlayer/ui/components/keyboard-shortcut'
import { AlertTriangle, ShieldOff, Trash2 } from 'lucide-react'
import { useCallback } from 'react'

import { HotkeyScopeBoundary } from '@/components/HotkeyScopeBoundary'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'

import { useSingleFlight } from './useSingleFlight'

const SHADOW_SCOPES = [HOTKEY_SCOPES.SETTINGS, HOTKEY_SCOPES.ROOT] as const

export type HostAction = 'delete' | 'revoke'

const HOST_ACTION_COPY = {
	delete: {
		title: 'Delete host?',
		consequence:
			'and its custom name are removed. Existing sessions are kept. It comes back if its daemon starts again, but its custom name cannot be restored.',
		confirmLabel: 'Delete host',
		pendingLabel: 'Deleting…',
		Icon: Trash2,
	},
	revoke: {
		title: 'Revoke host?',
		consequence:
			'loses every daemon credential you hold on it. A running daemon stops within a minute, and only a daemon launched again with a new launch token can use this host.',
		confirmLabel: 'Revoke host',
		pendingLabel: 'Revoking…',
		Icon: ShieldOff,
	},
} as const satisfies Record<HostAction, object>

type HostConfirmDialogProps = {
	action: HostAction
	open: boolean
	displayName: string
	isPending: boolean
	onOpenChange: (open: boolean) => void
	onConfirm: () => Promise<void>
}

export function HostConfirmDialog({
	action,
	open,
	displayName,
	isPending,
	onOpenChange,
	onConfirm,
}: HostConfirmDialogProps) {
	const copy = HOST_ACTION_COPY[action]
	const {
		run: runConfirmation,
		isInFlight: isConfirming,
		isInFlightNow: isConfirmingNow,
	} = useSingleFlight(onConfirm)
	const pending = isPending || isConfirming
	const changeOpen = useCallback(
		(next: boolean) => {
			if (!isPending && !isConfirmingNow()) onOpenChange(next)
		},
		[isPending, onOpenChange, isConfirmingNow],
	)
	const confirm = useCallback(async () => {
		if (open && !isPending) await runConfirmation()
	}, [open, isPending, runConfirmation])

	useHotkeys(
		'mod+enter',
		(event) => {
			event.preventDefault()
			event.stopPropagation()
			if (!pending) void confirm()
		},
		{ enabled: open, enableOnFormTags: true, scopes: [HOTKEY_SCOPES.HOST_CONFIRM_DIALOG] },
		[open, pending, confirm],
	)
	useHotkeys(
		'escape',
		(event) => {
			event.preventDefault()
			event.stopPropagation()
			changeOpen(false)
		},
		{ enabled: open, enableOnFormTags: true, scopes: [HOTKEY_SCOPES.HOST_CONFIRM_DIALOG] },
		[open, changeOpen],
	)

	return (
		<HotkeyScopeBoundary
			scope={HOTKEY_SCOPES.HOST_CONFIRM_DIALOG}
			isActive={open}
			rootScopeDisabled={true}
			shadowScopes={SHADOW_SCOPES}
			componentName="HostConfirmDialog"
		>
			<Dialog open={open} onOpenChange={changeOpen}>
				<DialogContent
					showCloseButton={!pending}
					onEscapeKeyDown={(event) => event.preventDefault()}
					onPointerDownOutside={(event) => event.preventDefault()}
				>
					<DialogHeader>
						<DialogTitle className="flex items-center gap-2 text-destructive">
							<AlertTriangle className="size-4" />
							{copy.title}
						</DialogTitle>
						<DialogDescription>
							<span className="font-medium text-foreground">{displayName}</span> {copy.consequence}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="secondary" onClick={() => changeOpen(false)} disabled={pending}>
							Cancel
							<KeyboardShortcut size="xs" className="ml-1">
								Esc
							</KeyboardShortcut>
						</Button>
						<Button variant="destructive" onClick={() => void confirm()} disabled={pending}>
							<copy.Icon className="size-3.5" />
							{pending ? copy.pendingLabel : copy.confirmLabel}
							<KeyboardShortcut size="xs" className="ml-1">
								{navigator.platform.toLowerCase().includes('mac') ? '⌘+Enter' : 'Ctrl+Enter'}
							</KeyboardShortcut>
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</HotkeyScopeBoundary>
	)
}
