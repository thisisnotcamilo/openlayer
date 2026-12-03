import { useEffect } from 'react'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { applyZoomLevel } from '@/integrations/desktop/zoom'
import { isTauri } from '@/lib/utils'

export function ZoomHandler() {
	const zoomLevel = useSettingsStore((s) => s.zoomLevel)
	const zoomScrollLockEnabled = useSettingsStore((s) => s.zoomScrollLockEnabled)

	useEffect(() => {
		if (isTauri()) {
			void applyZoomLevel(zoomLevel)
		}
	}, [zoomLevel])

	useEffect(() => {
		if (!isTauri() || !zoomScrollLockEnabled) return
		const handler = (e: WheelEvent) => {
			if (e.ctrlKey) {
				e.stopImmediatePropagation()
				e.preventDefault()
			}
		}
		window.addEventListener('wheel', handler, { capture: true, passive: false } as AddEventListenerOptions)
		return () => window.removeEventListener('wheel', handler, { capture: true } as EventListenerOptions)
	}, [zoomScrollLockEnabled])

	return null
}
