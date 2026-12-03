import * as Predicate from 'effect/Predicate'
import { toast } from 'sonner'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { openInEditor } from '@/integrations/desktop/editor'
import { pathExists, resolveLocalPath } from '@/integrations/desktop/filesystem'
import { logger } from '@/lib/logger'
import { isTauri } from '@/lib/utils'

interface OpenFileOptions {
	filePath: string
	workingDir?: string
	workspaceBaseDir?: string
}

function isAbsolutePath(filePath: string): boolean {
	return filePath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(filePath)
}

function joinPath(base: string, relative: string): string {
	const separator = base.includes('\\') ? '\\' : '/'
	const cleanBase = base.endsWith(separator) ? base.slice(0, -1) : base
	const cleanRelative = relative.startsWith(separator) ? relative.slice(1) : relative
	return `${cleanBase}${separator}${cleanRelative}`
}

function basename(filePath: string): string {
	const parts = filePath.split(/[\\/]/)
	return parts[parts.length - 1] || filePath
}

async function resolveRelativeFilePath({
	filePath,
	workingDir,
	workspaceBaseDir,
}: {
	filePath: string
	workingDir?: string
	workspaceBaseDir?: string
}): Promise<string> {
	const fallback = workingDir ? joinPath(workingDir, filePath) : filePath
	if (!workspaceBaseDir || !isTauri()) return fallback

	const candidates: string[] = []
	if (workingDir) candidates.push(joinPath(workingDir, filePath))
	candidates.push(joinPath(await resolveLocalPath(workspaceBaseDir), filePath))

	for (const candidate of candidates) {
		if (await pathExists(candidate)) return candidate
	}
	return fallback
}

export function openWorkingDirectoryInEditor(workingDirectory: string): void {
	const editor = useSettingsStore.getState().defaultEditor
	openInEditor({
		path: workingDirectory,
		editor: editor === 'system' ? null : editor,
	})
		.then(() => {
			toast.success(`Opened ${workingDirectory} - configure default editor in settings (⌘,)`)
		})
		.catch((error) => {
			// Tauri returns errors as plain strings, not Error objects
			const errorMessage = Predicate.isString(error)
				? error
				: Predicate.isError(error)
					? error.message
					: 'Unknown error'
			logger.error('Failed to open working directory in editor', error)

			if (errorMessage.includes('does not exist')) {
				toast.error('Directory not found', {
					description: 'The working directory no longer exists',
				})
			} else if (errorMessage.includes('is not installed')) {
				// Backend already provides a helpful message with a download link
				toast.error('Editor not found', {
					description: errorMessage,
				})
			} else {
				toast.error('Could not open editor', {
					description: errorMessage,
				})
			}
		})
}

function resolveFilePath({ filePath, workingDir, workspaceBaseDir }: OpenFileOptions): Promise<string> {
	return isAbsolutePath(filePath)
		? Promise.resolve(filePath)
		: resolveRelativeFilePath({ filePath, workingDir, workspaceBaseDir })
}

export async function copyFilePath(options: OpenFileOptions): Promise<void> {
	const fullPath = await resolveFilePath(options)
	try {
		await navigator.clipboard.writeText(fullPath)
		toast.success('Copied file path', { description: fullPath })
	} catch (error) {
		logger.error('Failed to copy file path to clipboard:', error)
		toast.error('Could not copy file path', { description: 'Clipboard access was denied. Try again.' })
	}
}

export async function openFileInEditor({ filePath, workingDir, workspaceBaseDir }: OpenFileOptions): Promise<void> {
	const fullPath = await resolveFilePath({ filePath, workingDir, workspaceBaseDir })

	if (isTauri()) {
		const editor = useSettingsStore.getState().defaultEditor

		try {
			await openInEditor({
				path: fullPath,
				editor: editor === 'system' ? null : editor,
			})

			const editorName = editor === 'system' ? 'default editor' : editor
			const configureHint = editor === 'system' ? ' (configure editor in settings)' : ''
			toast.success(`Opened ${basename(filePath)} in ${editorName}${configureHint}`)
		} catch (error) {
			const failure = Predicate.isError(error)
				? error
				: new Error('Unable to open the selected file in the editor', { cause: error })
			logger.error('Failed to open file in editor:', error)
			toast.error('Could not open file', { description: failure.message })
		}
	} else {
		try {
			await navigator.clipboard.writeText(fullPath)
			toast.info(`Copied path to clipboard: ${fullPath}`)
		} catch (error) {
			logger.error('Failed to copy path to clipboard:', error)
			toast.error('Could not copy path')
		}
	}
}
