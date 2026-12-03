import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import * as Schema from 'effect/Schema'

const decodeBundledFilePath = Schema.decodeUnknownSync(Schema.String)

export function parseBundledFilePath(input: unknown): string {
	return decodeBundledFilePath(input)
}

/** Maps each plugin-relative path to the path Bun embedded that file at. */
export type BundledPluginFiles = Readonly<Record<string, string>>

/**
 * Names the install directory, so any change to a bundled file installs fresh instead of reusing a stale copy.
 * Relative paths are hashed too, because a rename or a new `.sh` script changes what gets installed.
 */
export async function hashBundledPluginFiles(files: BundledPluginFiles): Promise<string> {
	const hash = createHash('sha256')
	const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))
	for (const [relativePath, embeddedPath] of entries) {
		hash.update(`${relativePath}\0`)
		hash.update(await readFile(embeddedPath))
		hash.update('\0')
	}
	return hash.digest('hex').slice(0, 16)
}
