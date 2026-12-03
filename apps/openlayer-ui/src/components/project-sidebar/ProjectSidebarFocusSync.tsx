import type { SidebarItem } from '@openlayer/ui/components/sidebar/types'

import { useFocusStore } from '@/hooks/stores/focusStore'
import { useMountEffect } from '@/hooks/useMountEffect'

import { visibleSidebarFocus } from './derive-project-sidebar'

export function ProjectSidebarFocusSync({ items }: { items: SidebarItem[] }) {
	useMountEffect(() => {
		const reconcile = () => {
			const state = useFocusStore.getState()
			const current = state.focusedSidebarItem
			const next = visibleSidebarFocus(current, items)
			if (current?.id !== next?.id || current?.type !== next?.type) state.setFocusedSidebarItem(next)
		}
		reconcile()
		return useFocusStore.subscribe(reconcile)
	})
	return null
}
