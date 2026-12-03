import { useEffectEvent } from 'react'

import { useMountEffect } from '@/hooks/useMountEffect'
import { registerViewportFileDrop, type ViewportFileDropHandler } from '@/lib/viewport-file-drop'

export function useViewportFileDrop(handler: ViewportFileDropHandler | null): void {
	const getHandler = useEffectEvent(() => handler)

	useMountEffect(() => registerViewportFileDrop({ getHandler }))
}
