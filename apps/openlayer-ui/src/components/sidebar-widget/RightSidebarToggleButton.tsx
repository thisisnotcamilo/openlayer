import { Button } from '@openlayer/ui/components/button'
import { KeyboardShortcut } from '@openlayer/ui/components/keyboard-shortcut'
import { Tooltip, TooltipContent, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import { PanelRightClose, PanelRightOpen } from 'lucide-react'

export function RightSidebarToggleButton({
	sidebarCollapsed,
	onToggleSidebar,
}: {
	sidebarCollapsed: boolean
	onToggleSidebar: () => void
}) {
	const label = sidebarCollapsed ? 'Open sidebar' : 'Close sidebar'
	const ToggleIcon = sidebarCollapsed ? PanelRightOpen : PanelRightClose

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button type="button" size="sm" variant="ghost" onClick={onToggleSidebar} aria-label={label}>
					<ToggleIcon className="size-4" />
				</Button>
			</TooltipTrigger>
			<TooltipContent side="bottom">
				<p className="flex items-center gap-1">
					{label} <KeyboardShortcut size="xs">S</KeyboardShortcut>
					<KeyboardShortcut size="xs">⇧+S</KeyboardShortcut>
				</p>
			</TooltipContent>
		</Tooltip>
	)
}
