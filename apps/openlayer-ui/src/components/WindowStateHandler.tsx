import { useMountEffect } from '@/hooks/useMountEffect'
import { cleanupWindowStateListeners, initWindowStateListeners } from '@/integrations/tauri/window'

export function WindowStateHandler() {
	useMountEffect(() => {
		void initWindowStateListeners()

		return () => {
			cleanupWindowStateListeners()
		}
	})

	return null
}
