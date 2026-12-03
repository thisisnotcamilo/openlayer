import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { describe, expect, it } from 'vitest'

const REPO = join(import.meta.dirname, '../../..')

// Only packages/identity writes the identity tables or reads credentials and auth events; everyone
// else reads users and memberships through Identity.directory. packages/db defines the tables.
const OWNERS = ['packages/identity/', 'packages/db/']

const IDENTITY_TABLE_EXPORTS = ['users', 'organizationMemberships', 'credentials', 'authEvents']
const IDENTITY_TABLE_NAMES = ['users', 'organization_memberships', 'credentials', 'auth_events']
const TABLE_MODULE =
	/from\s+['"]@openlayer\/db\/(?:tables\/(?:users|organization-memberships|credentials|auth-events)|schema)['"]/
const RAW_SQL = new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE|TRUNCATE)\\s+"?(?:${IDENTITY_TABLE_NAMES.join('|')})\\b`)

/** Pure: the rule violations in one file's source. */
function identityTableViolations(path: string, source: string): ReadonlyArray<string> {
	if (OWNERS.some((owner) => path.startsWith(owner))) return []
	const violations: Array<string> = []
	for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*(from\s+['"][^'"]+['"])/g)) {
		if (!TABLE_MODULE.test(match[2] ?? '')) continue
		const imported = (match[1] ?? '').split(',').map((name) =>
			name
				.trim()
				.split(/\s+as\s+/)[0]
				?.replace(/^type\s+/, ''),
		)
		for (const name of imported) {
			if (name && IDENTITY_TABLE_EXPORTS.includes(name)) violations.push(`${path}: imports the ${name} table`)
		}
	}
	if (RAW_SQL.test(source)) violations.push(`${path}: names an identity table in raw SQL`)
	return violations
}

function sourceFiles(directory: string): Array<string> {
	return readdirSync(directory).flatMap((entry) => {
		const path = join(directory, entry)
		if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) return []
		if (statSync(path).isDirectory()) return sourceFiles(path)
		return /\.tsx?$/.test(entry) ? [path] : []
	})
}

function workspaceSourceDirectories(): Array<string> {
	return ['apps', 'packages', 'contracts'].flatMap((group) =>
		readdirSync(join(REPO, group))
			.map((name) => join(REPO, group, name, 'src'))
			.filter((path) => {
				try {
					return statSync(path).isDirectory()
				} catch {
					return false
				}
			}),
	)
}

describe('identity table ownership', () => {
	it('finds a write to the credential ledger from outside the identity package', () => {
		const offender = [
			"import { credentials } from '@openlayer/db/tables/credentials'",
			'await db.insert(credentials).values(row)',
		].join('\n')
		expect(identityTableViolations('apps/openlayer-api/src/rogue.ts', offender)).toEqual([
			'apps/openlayer-api/src/rogue.ts: imports the credentials table',
		])
		expect(
			identityTableViolations('apps/openlayer-api/src/rogue.ts', 'sql`UPDATE users SET status = ${status}`'),
		).toEqual(['apps/openlayer-api/src/rogue.ts: names an identity table in raw SQL'])
		expect(
			identityTableViolations(
				'apps/openlayer-api/src/fine.ts',
				"import { organizationRoleValues } from '@openlayer/db/tables/organization-memberships'",
			),
		).toEqual([])
		expect(identityTableViolations('packages/identity/src/internal/directory.ts', offender)).toEqual([])
	})

	it('holds across every workspace source directory', () => {
		const violations = workspaceSourceDirectories()
			.flatMap(sourceFiles)
			.flatMap((path) => identityTableViolations(relative(REPO, path), readFileSync(path, 'utf8')))
		expect(violations).toEqual([])
	})
})
