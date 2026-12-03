import { getVersion as getTauriVersion } from '@tauri-apps/api/app'

import { isTauri } from '@/lib/utils'

export function getAppVersion(): Promise<string | null> {
	if (isTauri()) return getTauriVersion()
	return Promise.resolve(null)
}
