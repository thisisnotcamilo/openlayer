import { appendFile, lstat, mkdir, readdir, readlink, rename, rm, symlink, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { checkArtifactsGitignored } from '@/effects/check-artifacts-gitignored'
import type { DaemonRuntime } from '@/effects/runtime'
import { openlayerStateDir } from '@/lib/state-dir'
import { logger } from '@/logger'

export function getArtifactStorageRoot(): string {
	return join(openlayerStateDir(), 'artifacts')
}

export function getArtifactStoragePath(taskId: string): string {
	return join(getArtifactStorageRoot(), taskId)
}

export function getArtifactSymlinkPath(cwd: string, taskSlug: string): string {
	return join(cwd, '.openlayer', 'tasks', taskSlug)
}

export async function ensureArtifactSymlink(
	cwd: string,
	taskId: string,
	taskSlug: string,
): Promise<{ storagePath: string; symlinkPath: string }> {
	const storagePath = getArtifactStoragePath(taskId)
	const symlinkPath = getArtifactSymlinkPath(cwd, taskSlug)

	await mkdir(storagePath, { recursive: true })

	await mkdir(dirname(symlinkPath), { recursive: true })

	try {
		const stats = await lstat(symlinkPath)
		if (stats.isSymbolicLink()) {
			const existingTarget = await readlink(symlinkPath)
			if (existingTarget === storagePath) {
				logger.debug({ taskId, taskSlug, symlinkPath }, 'Symlink already exists and is correct')
				return { storagePath, symlinkPath }
			}
			logger.info({ taskId, taskSlug, existingTarget, storagePath }, 'Updating symlink target')
			await unlink(symlinkPath)
		} else if (stats.isDirectory()) {
			logger.info({ taskId, taskSlug, symlinkPath, storagePath }, 'Migrating plain directory to symlink')
			const files = await readdir(symlinkPath)
			for (const file of files) {
				await rename(join(symlinkPath, file), join(storagePath, file))
			}
			await rm(symlinkPath, { recursive: true })
		} else {
			logger.warn({ taskId, taskSlug, symlinkPath }, 'Unexpected file at symlink path, removing')
			await unlink(symlinkPath)
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw error
		}
	}

	try {
		await symlink(storagePath, symlinkPath)
		logger.info({ taskId, taskSlug, symlinkPath, storagePath }, 'Created artifact symlink')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
			const existingTarget = await readlink(symlinkPath)
			if (existingTarget === storagePath) {
				logger.debug({ taskId, taskSlug }, 'Symlink created by concurrent caller, target is correct')
			} else {
				throw new Error(`Concurrent symlink creation conflict: expected ${storagePath}, got ${existingTarget}`)
			}
		} else {
			throw error
		}
	}
	return { storagePath, symlinkPath }
}

// Worktrees have a `.git` file, not a directory, so any `.git` entry counts.
export async function isGitRepository(cwd: string): Promise<boolean> {
	try {
		await lstat(join(cwd, '.git'))
		return true
	} catch {
		return false
	}
}

async function appendGitignoreEntryWhenMissing(cwd: string, daemonRuntime: DaemonRuntime): Promise<void> {
	if ((await daemonRuntime.runPromise(checkArtifactsGitignored({ cwd }))) !== 'not-ignored') return
	const gitignorePath = join(cwd, '.gitignore')
	const entry = '.openlayer/tasks/'

	await appendFile(gitignorePath, `\n# openlayer artifacts (cloud-synced)\n${entry}\n`)
	logger.info({ cwd }, 'Added .openlayer/tasks/ to .gitignore')
}

const gitignoreUpdatesByDirectory = new Map<string, Promise<void>>()

// Sessions that start together in one repository would each see the entry missing and each append it, so the
// check and the append run one at a time per directory.
function ensureGitignore(cwd: string, daemonRuntime: DaemonRuntime): Promise<void> {
	const previous = gitignoreUpdatesByDirectory.get(cwd) ?? Promise.resolve()
	const update = previous.catch(() => undefined).then(() => appendGitignoreEntryWhenMissing(cwd, daemonRuntime))
	gitignoreUpdatesByDirectory.set(cwd, update)
	void update
		.catch(() => undefined)
		.finally(() => {
			if (gitignoreUpdatesByDirectory.get(cwd) === update) gitignoreUpdatesByDirectory.delete(cwd)
		})
	return update
}

export async function setupArtifactPaths(
	cwd: string,
	taskId: string,
	taskSlug: string,
	daemonRuntime: DaemonRuntime,
): Promise<{ storagePath: string; symlinkPath: string }> {
	const { storagePath, symlinkPath } = await ensureArtifactSymlink(cwd, taskId, taskSlug)

	try {
		if (await isGitRepository(cwd)) {
			await ensureGitignore(cwd, daemonRuntime)
		} else {
			logger.debug({ cwd }, 'Skipping .gitignore setup: cwd is not a git repository (workspace root launch)')
		}
	} catch (error) {
		logger.warn({ cwd, error }, 'Failed to ensure .gitignore for artifacts; continuing without it')
	}

	return { storagePath, symlinkPath }
}
