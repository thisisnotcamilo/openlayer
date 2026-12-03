import { toCanonicalOperation } from '@openlayer/ui/lib/tool-names'

export type ArtifactOperation = 'Read' | 'Edit' | 'Write' | 'MultiEdit'
export type ArtifactCategory = 'source' | 'edited' | 'new' | 'unreferenced'

function isArtifactOperation(operation: string | undefined): operation is ArtifactOperation {
	return operation === 'Read' || operation === 'Write' || operation === 'Edit' || operation === 'MultiEdit'
}

export function categorizeArtifact(operations: string[]): ArtifactCategory[] {
	const canonicalOperations = operations
		.map((operation) => toCanonicalOperation(operation) ?? operation)
		.filter(isArtifactOperation)

	if (canonicalOperations.length === 0) return []

	const firstOp = canonicalOperations[0]
	const hasRead = canonicalOperations.includes('Read')
	const hasWrite = canonicalOperations.includes('Write')
	const hasEdit = canonicalOperations.includes('Edit') || canonicalOperations.includes('MultiEdit')

	if (firstOp === 'Write') {
		return ['new']
	}

	const categories: ArtifactCategory[] = []

	if (firstOp === 'Read' || (hasRead && !hasWrite && !hasEdit)) {
		categories.push('source')
	}

	if (hasEdit || (hasWrite && hasRead)) {
		categories.push('edited')
	}

	if (hasRead && !hasWrite && !hasEdit && !categories.includes('source')) {
		categories.push('source')
	}

	return categories
}

export function isArtifactPath(filePath: string): boolean {
	const normalized = filePath.replace(/^\.\//, '')
	return (
		normalized.startsWith('.openlayer/tasks/') ||
		normalized.startsWith('thoughts/') ||
		normalized.includes('/.openlayer/tasks/') ||
		normalized.includes('/thoughts/')
	)
}

export function extractArtifactPath(filePath: string): string | null {
	const normalized = filePath.replace(/^\.\//, '')

	if (normalized.startsWith('.openlayer/tasks/') || normalized.startsWith('thoughts/')) {
		return normalized
	}

	const hlMatch = normalized.match(/\/.openlayer\/tasks\/(.*)$/)
	if (hlMatch) {
		return `.openlayer/tasks/${hlMatch[1]}`
	}

	const thoughtsMatch = normalized.match(/\/thoughts\/(.*)$/)
	if (thoughtsMatch) {
		return `thoughts/${thoughtsMatch[1]}`
	}

	return null
}
