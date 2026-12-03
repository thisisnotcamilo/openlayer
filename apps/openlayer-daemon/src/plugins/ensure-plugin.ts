import { access, chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { openlayerStateDir } from '@/lib/state-dir'
import { logger } from '@/logger'

import { type BundledPluginFiles, hashBundledPluginFiles } from './bundled-file'
import { openlayerEmbeddedFiles } from './bundled-openlayer-plugin'
import { embeddedFiles } from './bundled-rpi-plugin'

const defaultPluginsDir = () => join(openlayerStateDir(), 'plugins')
const MODULE_DIRECTORY = dirname(fileURLToPath(import.meta.url))
const pendingPluginWrites = new Map<string, Promise<string>>()

async function pathExists(path: string): Promise<boolean> {
	try {
		await access(path)
		return true
	} catch {
		return false
	}
}

function isDevMode(): boolean {
	return process.env.OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN === 'true'
}

function getSourcePluginPath(): string {
	return join(MODULE_DIRECTORY, '..', '..', '..', 'openlayer-rpi-claude-plugin')
}

function getSourceOpenlayerPluginPath(): string {
	return join(MODULE_DIRECTORY, '..', '..', '..', 'openlayer-claude-plugin')
}

async function writeEmbeddedPluginFiles(
	pluginsDir: string,
	pluginDir: string,
	tempPrefix: string,
	files: BundledPluginFiles,
): Promise<string> {
	const tempDir = join(pluginsDir, `.${tempPrefix}-temp-${crypto.randomUUID()}`)

	for (const [relativePath, embeddedPath] of Object.entries(files)) {
		const content = await readFile(embeddedPath, 'utf-8')
		const fullPath = join(tempDir, relativePath)
		await mkdir(dirname(fullPath), { recursive: true })
		await writeFile(fullPath, content, 'utf-8')
		if (relativePath.startsWith('skills/') && relativePath.includes('/scripts/') && relativePath.endsWith('.sh')) {
			await chmod(fullPath, 0o755)
		}
	}

	await mkdir(dirname(pluginDir), { recursive: true })

	try {
		await rename(tempDir, pluginDir)
	} catch (err) {
		await rm(tempDir, { recursive: true, force: true })
		const code = (err as NodeJS.ErrnoException).code
		if (code === 'ENOTEMPTY' || code === 'EEXIST') {
			return pluginDir
		}
		throw err
	}

	return pluginDir
}

/**
 * Installs a bundled plugin into `<pluginsDir>/<pluginName>/<content hash>`, reusing that directory when it exists.
 * Directories for older content are left in place: a Claude session started before a daemon upgrade may still read them.
 */
export async function installBundledPlugin({
	pluginsDir,
	pluginName,
	files,
}: {
	pluginsDir: string
	pluginName: string
	files: BundledPluginFiles
}): Promise<string> {
	const pluginDir = join(pluginsDir, pluginName, await hashBundledPluginFiles(files))
	if (await pathExists(pluginDir)) return pluginDir

	const pending = pendingPluginWrites.get(pluginDir)
	if (pending) return pending

	const writePromise = writeEmbeddedPluginFiles(pluginsDir, pluginDir, pluginName, files)
	pendingPluginWrites.set(pluginDir, writePromise)

	try {
		return await writePromise
	} finally {
		if (pendingPluginWrites.get(pluginDir) === writePromise) pendingPluginWrites.delete(pluginDir)
	}
}

export async function ensureRpiPluginOnDisk({ baseDir }: { baseDir?: string } = {}): Promise<string> {
	const explicitDevPath = process.env.OPENLAYER_RPI_PLUGIN_PATH
	if (explicitDevPath) {
		return explicitDevPath
	}

	if (isDevMode()) {
		const sourcePluginPath = getSourcePluginPath()
		if (await pathExists(sourcePluginPath)) {
			return sourcePluginPath
		}
		logger.warn({ sourcePluginPath }, 'Dev mode detected but source plugin not found, falling back to bundled')
	}

	return installBundledPlugin({
		pluginsDir: baseDir ?? defaultPluginsDir(),
		pluginName: 'openlayer-rpi',
		files: embeddedFiles,
	})
}

export async function ensureOpenlayerPluginOnDisk({ baseDir }: { baseDir?: string } = {}): Promise<string> {
	const explicitDevPath = process.env.OPENLAYER_PLUGIN_PATH
	if (explicitDevPath) return explicitDevPath

	if (isDevMode()) {
		const sourcePluginPath = getSourceOpenlayerPluginPath()
		if (await pathExists(sourcePluginPath)) return sourcePluginPath
		logger.warn({ sourcePluginPath }, 'Dev mode detected but openlayer plugin not found, falling back to bundled')
	}

	return installBundledPlugin({
		pluginsDir: baseDir ?? defaultPluginsDir(),
		pluginName: 'openlayer',
		files: openlayerEmbeddedFiles,
	})
}
