import { useFocusStore } from '@/hooks/stores/focusStore'
import { useMountEffect } from '@/hooks/useMountEffect'

// Render with `key={sessionId}`: the session detail page is not remounted on param changes.
export function SessionFocusSync({ sessionId }: { sessionId: string }) {
	useMountEffect(() => {
		useFocusStore.getState().setFocusedSessionId(sessionId, 'keyboard')
		return () => {
			useFocusStore.getState().setFocusedSessionId(null, 'keyboard')
		}
	})
	return null
}
