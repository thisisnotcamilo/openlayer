// Node only, so the browser entry points never reach node:fs.

import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { SessionStore, StoredSession } from './index'

const isStoredSession = (value: unknown): value is StoredSession =>
	typeof value === 'object' && value !== null && 'session' in value && typeof value.session === 'string'

/** The CLI and plugin session file: 0600 in a 0700 directory, replaced whole by every write. */
export function fileStore(path: string): SessionStore {
	return {
		read: async () => {
			try {
				const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
				// A file written before the server held one team also carries organizationId; drop it.
				return isStoredSession(parsed) ? { session: parsed.session } : null
			} catch {
				return null
			}
		},
		write: async (value) => {
			const directory = dirname(path)
			await mkdir(directory, { recursive: true, mode: 0o700 })
			// mkdir leaves the mode of a directory that already exists alone.
			await chmod(directory, 0o700)
			const temporary = `${path}.${randomUUID()}.tmp`
			await writeFile(temporary, JSON.stringify(value), { mode: 0o600 })
			await rename(temporary, path)
		},
		clear: () => rm(path, { force: true }),
	}
}
