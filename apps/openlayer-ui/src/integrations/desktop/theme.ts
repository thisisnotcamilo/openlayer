import type { WindowTheme } from '@openlayer/openlayer-electron-rpc'
import type { Theme } from '@openlayer/ui/components/theme-provider'
import { themeToAppearance } from '@openlayer/ui/lib/theme-appearance-mapping'

import { setWindowAppearance as setTauriWindowAppearance } from '@/integrations/tauri/theme'
import { isTauri } from '@/lib/utils'

export function setWindowTheme(theme: Theme): Promise<void> {
	return setWindowAppearance(themeToAppearance[theme])
}

export async function setWindowAppearance(appearance: WindowTheme): Promise<void> {
	if (isTauri()) return setTauriWindowAppearance(appearance)
}
