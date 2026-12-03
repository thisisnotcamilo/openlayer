import { pickExistingDirectory as pickTauriDirectory } from '@/integrations/tauri/directory-picker'
import { isTauri } from '@/lib/utils'

export async function pickExistingDirectory(): Promise<string | null> {
	if (isTauri()) return pickTauriDirectory()
	return null
}
