import { useState } from 'react'

import { useMountEffect } from '@/hooks/useMountEffect'
import { getHomeDirectory } from '@/integrations/desktop/filesystem'
import { isTauri } from '@/lib/utils'

/** Consumers must tolerate null; the daemon expands `~` at launch anyway. */
export function useHomeDirectory(): string | null {
	const [home, setHome] = useState<string | null>(null)

	useMountEffect(() => {
		if (!isTauri()) return
		let cancelled = false
		getHomeDirectory()
			.then((dir) => {
				if (!cancelled && dir !== null) setHome(dir)
			})
			.catch(() => {})
		return () => {
			cancelled = true
		}
	})

	return home
}
