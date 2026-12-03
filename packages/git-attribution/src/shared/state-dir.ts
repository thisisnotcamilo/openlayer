import { mkdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * The machine-local openlayer state directory (`~/.openlayer/openlayer` unless OPENLAYER_STATE_DIR
 * overrides it). The desktop app sets it to one directory per server, and the hook processes
 * inherit it from the daemon, so each server keeps its own journal. The daemon's
 * `openlayerStateDir` (apps/openlayer-daemon/src/lib/state-dir.ts) must apply the same rule.
 *
 * Deliberately a LEAF module (node builtins only): it is read by BOTH the daemon (long-lived
 * process) and the CLI hook processes that Claude Code spawns per tool call, and those two must
 * agree on the path or the cross-process authorship journal (./git/authorship-journal) silently
 * splits into two stores that never meet.
 */
export function openlayerStateDir(): string {
	return process.env.OPENLAYER_STATE_DIR || join(homedir(), '.openlayer', 'openlayer')
}

/**
 * Best-effort, last-writer-wins JSON breadcrumb in the state dir (atomic tmp+rename so readers
 * never see a torn file; every failure swallowed — a breadcrumb must never affect the work it
 * reports on). Shared by the capability cache and the attribution health/expired files.
 */
export async function writeStateBreadcrumb(fileName: string, payload: Record<string, unknown>): Promise<void> {
	try {
		const dir = openlayerStateDir()
		await mkdir(dir, { recursive: true })
		const path = join(dir, fileName)
		const tmp = `${path}.write.${process.pid}`
		await writeFile(tmp, `${JSON.stringify({ at: new Date().toISOString(), ...payload })}\n`)
		await rename(tmp, path)
	} catch {
		// best effort by contract
	}
}
