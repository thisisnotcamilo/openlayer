import { resolve } from 'node:path'

import { getArtifactStorageRoot } from '@/lib/artifact-paths'

export function getFilePath(toolInput: unknown): string | undefined {
	if (typeof toolInput === 'object' && toolInput !== null) {
		const input = toolInput as { file_path?: unknown }
		if (typeof input.file_path === 'string') {
			return input.file_path
		}
	}
	return undefined
}

export function getCommand(toolInput: unknown): string | undefined {
	if (typeof toolInput === 'object' && toolInput !== null) {
		const input = toolInput as { command?: unknown }
		if (typeof input.command === 'string') {
			return input.command
		}
	}
	return undefined
}

export function isWhitelistedBashCommand(command: string): boolean {
	const trimmed = command.trim()
	return trimmed === 'rpi' || trimmed.startsWith('rpi ')
}

export function isArtifactPath(rawPath: string, cwd: string): boolean {
	const filePath = rawPath.startsWith('/') ? rawPath : resolve(cwd, rawPath)
	const rpiPrefix = `${resolve(cwd, 'rpi')}/`
	const openlayerPrefix = `${resolve(cwd, '.openlayer', 'tasks')}/`
	const artifactStoragePrefix = `${resolve(getArtifactStorageRoot())}/`
	return (
		filePath.startsWith(rpiPrefix) ||
		filePath.startsWith(openlayerPrefix) ||
		filePath.startsWith(artifactStoragePrefix)
	)
}

export function isWhitelisted(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
	if (toolName === 'Skill') {
		return true
	}

	if (toolName === 'Bash') {
		const command = getCommand(input)
		if (command && isWhitelistedBashCommand(command)) {
			return true
		}
		return false
	}

	if (toolName === 'Read' || toolName === 'Write' || toolName === 'Edit') {
		const filePath = getFilePath(input)
		if (filePath && isArtifactPath(filePath, cwd)) {
			return true
		}
		return false
	}

	// openlayer comment MCP tools are whitelisted (low-risk, reversible actions)
	if (
		toolName === 'mcp__openlayer__get_artifact_comments' ||
		toolName === 'mcp__openlayer__update_artifact_comments' ||
		toolName === 'mcp__openlayer__reply_to_artifact_comment' ||
		toolName === 'mcp__openlayer__get_diff_comments' ||
		toolName === 'mcp__openlayer__update_diff_comments' ||
		toolName === 'mcp__openlayer__reply_to_diff_comment'
	) {
		return true
	}

	return false
}
