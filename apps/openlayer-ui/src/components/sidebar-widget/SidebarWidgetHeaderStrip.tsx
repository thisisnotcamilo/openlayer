import type { ReactNode } from 'react'

import { sidebarSurfaceClass } from '@/components/sidebar-surface'
import { FOCUSED_AREAS } from '@/hooks/stores/focus-areas'
import { useFocusStore } from '@/hooks/stores/focusStore'
import { cn } from '@/lib/utils'

export function SidebarWidgetHeaderStrip({ children }: { children?: ReactNode }) {
	const isRightPaneFocused = useFocusStore((state) => state.focusedArea === FOCUSED_AREAS.RIGHT_PANE)
	return (
		<div
			data-tauri-drag-region
			className={cn(
				'flex h-9 shrink-0 items-center justify-end gap-2 overflow-hidden px-3 text-muted-foreground',
				sidebarSurfaceClass(isRightPaneFocused),
			)}
		>
			{children}
		</div>
	)
}
