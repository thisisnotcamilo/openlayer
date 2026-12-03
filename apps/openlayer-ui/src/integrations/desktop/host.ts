import { getHostId as getTauriHostId } from '@/integrations/tauri/daemon'
import { isTauri } from '@/lib/utils'

export async function getHostId(): Promise<string | null> {
	if (isTauri()) return getTauriHostId()
	return null
}
