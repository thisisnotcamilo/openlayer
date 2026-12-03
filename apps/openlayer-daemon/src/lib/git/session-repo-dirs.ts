import type { DaemonServices } from '@/agents/claudecode/types'
import { resolveSessionWorkspaceView } from '@/effects/services/task-workspace-context/resolve-session-workspace-view'
import { normalizePath } from '@/lib/utils'
import { materializedWorkspaceRepoDirectories } from '@/lib/workspace/render-workspace-information'

export interface SessionRepoDirsSession {
	working_directory: string
	task_id: string | null
	host_id: string
}

export type WorkspaceSetupRows = DaemonServices['collections']['workspaceSetup']['toArray']

/** `setupRows` is taken from the caller because `.toArray` builds a fresh array per access. */
export async function sessionRepoDirs(input: {
	session: SessionRepoDirsSession
	services: DaemonServices
	setupRows: WorkspaceSetupRows
}): Promise<string[]> {
	const { session, services, setupRows } = input
	// A `~`-prefixed working_directory would hand git an invalid cwd.
	const workingDirectory = normalizePath(session.working_directory)
	const dirs = [workingDirectory]
	try {
		if (session.task_id) {
			const task = services.collections.tasks.get(session.task_id)
			if (task) {
				const { view } = await services.daemonRuntime.runPromise(
					resolveSessionWorkspaceView({ task, hostId: session.host_id, setupRows, freshness: 'tracking' }),
				)
				if (view) {
					dirs.push(...materializedWorkspaceRepoDirectories(view, workingDirectory))
				}
			}
		}
	} catch {}
	return dirs
}
