#!/usr/bin/env bun
// Fails when a workspace config field or a skill exists in code but not on its reference page, so the
// hand-written reference tables cannot silently fall behind the schema and the plugins.

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { WorkspaceLocalConfigFileSchema } from '../apps/openlayer-ui/src/lib/workspace-config-schema'

const WORKSPACE_CONFIG_PAGE = 'docs/reference/workspace-config.md'
const SKILLS_PAGE = 'docs/reference/skills-workflows.md'
const SKILL_FOLDERS = ['apps/openlayer-claude-plugin/skills', 'apps/openlayer-rpi-claude-plugin/skills']

type SchemaDefinition = {
	def: {
		type: string
		innerType?: SchemaDefinition
		element?: SchemaDefinition
		shape?: Record<string, SchemaDefinition>
	}
}

/** Walks zod's own schema definitions, because the repo root does not depend on zod. */
export function schemaFieldNames(schema: SchemaDefinition): string[] {
	const { type, innerType, element, shape } = schema.def
	if (type === 'optional' && innerType) return schemaFieldNames(innerType)
	if (type === 'array' && element) return schemaFieldNames(element)
	if (type !== 'object' || !shape) return []
	return Object.entries(shape).flatMap(([name, field]) => [name, ...schemaFieldNames(field)])
}

export function skillNames(repoRoot: string): string[] {
	return SKILL_FOLDERS.flatMap((folder) =>
		readdirSync(join(repoRoot, folder), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => {
				const skill = readFileSync(join(repoRoot, folder, entry.name, 'SKILL.md'), 'utf8')
				return /^name:\s*(\S+)\s*$/m.exec(skill)?.[1] ?? entry.name
			}),
	)
}

/** A name counts as documented when the page shows it in code font, optionally as a command such as `/rpi:create-plan`. */
export function missingNames(names: string[], page: string): string[] {
	const documented = new Set([...page.matchAll(/`\/?(?:[\w-]+:)?([^`\s:]+)`/g)].map((match) => match[1]))
	return [...new Set(names)].filter((name) => !documented.has(name)).sort()
}

if (import.meta.main) {
	const repoRoot = resolve(import.meta.dir, '..')
	const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8')
	const failures = [
		...missingNames(schemaFieldNames(WorkspaceLocalConfigFileSchema), read(WORKSPACE_CONFIG_PAGE)).map(
			(name) => `${WORKSPACE_CONFIG_PAGE} does not document the workspace config field \`${name}\``,
		),
		...missingNames(skillNames(repoRoot), read(SKILLS_PAGE)).map(
			(name) => `${SKILLS_PAGE} does not document the skill \`${name}\``,
		),
	]
	if (failures.length > 0) {
		console.error(
			`check-reference-coverage: ${failures.length} missing\n${failures.map((line) => `  ${line}`).join('\n')}`,
		)
		process.exit(1)
	}
	console.log('check-reference-coverage: clean')
}
