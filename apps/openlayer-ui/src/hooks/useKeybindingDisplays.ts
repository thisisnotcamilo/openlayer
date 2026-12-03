import { useMemo } from 'react'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { type KeybindingDisplays, resolveKeybindingDisplays } from '@/hotkeysCatalog'

export function useKeybindingDisplays(): KeybindingDisplays {
	const archiveKeybinding = useSettingsStore((state) => state.archiveKeybinding)
	const sendMessageKeybinding = useSettingsStore((state) => state.sendMessageKeybinding)
	return useMemo(
		() => resolveKeybindingDisplays({ archiveKeybinding, sendMessageKeybinding }),
		[archiveKeybinding, sendMessageKeybinding],
	)
}
