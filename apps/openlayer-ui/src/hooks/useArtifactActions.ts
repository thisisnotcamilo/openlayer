import { useCopyToClipboard } from '@uidotdev/usehooks'
import { useCallback } from 'react'
import { toast } from 'sonner'

import { openFileInEditor } from '@/lib/file-opener'
import { isTauri } from '@/lib/utils'
import { extractArtifactPath } from '@/utils/artifact-categorization'

import { useLocalTaskArtifactDirectory } from './useLocalTaskArtifactDirectory'

function joinPath(basePath: string, relativePath: string): string {
	return `${basePath.replace(/\/+$/, '')}/${relativePath.replace(/^\/+/, '')}`
}

export interface UseArtifactActionsProps {
	artifactId?: string | null
	taskId: string
	filePath?: string
	isColocated?: boolean
}

export function useArtifactActions({ artifactId, taskId, filePath, isColocated }: UseArtifactActionsProps) {
	const [, copyToClipboard] = useCopyToClipboard()
	const workingDirectory = useLocalTaskArtifactDirectory(taskId)
	const localFilePath = filePath ? (extractArtifactPath(filePath) ?? filePath) : undefined

	const handleOpenInEditor = useCallback(() => {
		if (!localFilePath || !workingDirectory) return
		if (isTauri() && !(isColocated ?? true)) {
			const fullPath = joinPath(workingDirectory, localFilePath)
			void copyToClipboard(fullPath)
			toast.success('Path copied to clipboard', { duration: 3000 })
			return
		}
		void openFileInEditor({
			filePath: localFilePath,
			workingDir: workingDirectory,
		})
	}, [localFilePath, workingDirectory, isColocated, copyToClipboard])

	const handleCopyPath = useCallback(() => {
		if (!localFilePath || !workingDirectory) return
		const fullPath = joinPath(workingDirectory, localFilePath)
		void copyToClipboard(fullPath)
		toast.success('Path copied to clipboard', { duration: 3000, closeButton: true })
	}, [localFilePath, workingDirectory, copyToClipboard])

	const handleCopyRelativePath = useCallback(() => {
		if (!localFilePath || !workingDirectory) return
		void copyToClipboard(localFilePath)
		toast.success('Relative path copied to clipboard', { duration: 3000, closeButton: true })
	}, [localFilePath, workingDirectory, copyToClipboard])

	return {
		handleOpenInEditor,
		handleCopyPath,
		handleCopyRelativePath,
		hasArtifactActions: !!artifactId,
		hasFileActions: !!localFilePath && !!workingDirectory,
	}
}
