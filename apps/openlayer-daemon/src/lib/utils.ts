import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import * as Predicate from 'effect/Predicate'

export function normalizePath(filePath: string) {
	return filePath === '~' || filePath.startsWith('~/') ? path.join(homedir(), filePath.slice(1)) : filePath
}

export interface WorkingDirectoryValidation {
	valid: boolean
	error?: string
}

export async function validateWorkingDirectory(filePath: string): Promise<WorkingDirectoryValidation> {
	const normalizedPath = normalizePath(filePath)

	try {
		const stats = await stat(normalizedPath)
		if (!stats.isDirectory()) {
			return { valid: false, error: `Path is not a directory: ${filePath}` }
		}
		return { valid: true }
	} catch (err) {
		if (Predicate.hasProperty(err, 'code') && err.code === 'ENOENT') {
			return { valid: false, error: `Working directory does not exist: ${filePath}` }
		}
		return { valid: false, error: `Cannot access working directory: ${filePath}` }
	}
}
