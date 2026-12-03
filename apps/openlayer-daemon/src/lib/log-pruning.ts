import { readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

import {
	daemonEffectLogFilePath,
	daemonErrorLogFilePath,
	daemonLogFilePath,
	workspaceSetupLogDirectory,
} from '@/lib/log-paths'

const LOG_RETENTION_FILE_COUNT = 20
const LOG_RETENTION_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000

/**
 * Deletes a log file only when it is outside the newest LOG_RETENTION_FILE_COUNT of its family and
 * older than LOG_RETENTION_MAX_AGE_MS, so either rule alone is enough to keep a file.
 */
export async function pruneLogFiles(options: {
	directory: string
	families: ReadonlyArray<RegExp>
	keep: ReadonlyArray<string>
	now?: number
}): Promise<string[]> {
	const now = options.now ?? Date.now()
	const keep = new Set(options.keep.map((file) => path.resolve(file)))
	const names = await readdir(options.directory).catch((error: NodeJS.ErrnoException) => {
		if (error.code === 'ENOENT') return []
		throw error
	})
	const deleted: string[] = []
	for (const family of options.families) {
		const files = await Promise.all(
			names
				.filter((name) => family.test(name))
				.map(async (name) => {
					const file = path.join(options.directory, name)
					const stats = await stat(file)
					return { file, mtimeMs: stats.mtimeMs, isFile: stats.isFile() }
				}),
		)
		const newestFirst = files.filter((f) => f.isFile).sort((a, b) => b.mtimeMs - a.mtimeMs)
		for (const { file, mtimeMs } of newestFirst.slice(LOG_RETENTION_FILE_COUNT)) {
			if (now - mtimeMs <= LOG_RETENTION_MAX_AGE_MS || keep.has(path.resolve(file))) continue
			await unlink(file)
			deleted.push(file)
		}
	}
	return deleted
}

/**
 * Workspace setup logs survive only for failed setups and are referenced only by daemon log lines,
 * which age out under the same policy, so the same retention applies to both.
 */
export async function pruneDaemonLogFiles(): Promise<string[]> {
	const deleted = await Promise.all([
		pruneLogFiles({
			directory: path.dirname(daemonLogFilePath),
			families: [/^openlayerd-.*\.jsonl$/, /^error-openlayerd-.*\.jsonl$/, /^effect-openlayerd-.*\.jsonl$/],
			keep: [daemonLogFilePath, daemonErrorLogFilePath, daemonEffectLogFilePath],
		}),
		pruneLogFiles({ directory: workspaceSetupLogDirectory, families: [/\.log$/], keep: [] }),
	])
	return deleted.flat()
}
