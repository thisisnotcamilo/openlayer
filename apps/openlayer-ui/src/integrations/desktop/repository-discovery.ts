import type { DiscoveredGitRepository } from '@openlayer/openlayer-electron-rpc'

import { resolveLocalPath } from '@/integrations/desktop/filesystem'
import * as tauriDiscovery from '@/integrations/tauri/repository-discovery'
import { isTauri } from '@/lib/utils'

export async function discoverGitRepositories(directory: string): Promise<ReadonlyArray<DiscoveredGitRepository>> {
	const resolved = await resolveLocalPath(directory)
	if (isTauri()) return tauriDiscovery.discoverGitRepositories(resolved)
	return []
}
