import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

/** Reads the named values of the instance file ($OPENLAYER_INSTANCE_ENV or deploy/instance.env), the untracked values of one instance (see instance.env.example). */
export function readInstanceEnv<const Key extends string>(repo: string, keys: ReadonlyArray<Key>): Record<Key, string> {
	const file = process.env.OPENLAYER_INSTANCE_ENV || join(repo, 'deploy/instance.env')
	if (!existsSync(file)) throw new Error(`missing ${file}; copy instance.env.example next to it and fill it in`)
	const values = parseEnv(readFileSync(file, 'utf8'))
	const entries = keys.map((key) => {
		const value = values[key]
		if (!value || value.includes('<')) throw new Error(`${file}: set ${key} (see instance.env.example)`)
		return [key, value] as const
	})
	return Object.fromEntries(entries) as Record<Key, string>
}
