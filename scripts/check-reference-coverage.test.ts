import { describe, expect, test } from 'vitest'

import { WorkspaceLocalConfigFileSchema } from '../apps/openlayer-ui/src/lib/workspace-config-schema'
import { missingNames, schemaFieldNames } from './check-reference-coverage'

describe('schemaFieldNames', () => {
	test('reaches fields nested in optional arrays of objects, including local-only fields', () => {
		// Given the local workspace config schema, whose repo entries sit in an optional array
		// Then the walk returns both top-level and repo-entry fields, and the local-only $patch
		const names = schemaFieldNames(WorkspaceLocalConfigFileSchema)
		expect(names).toEqual(expect.arrayContaining(['pathTemplate', 'repos', 'localPath', 'primary', '$patch']))
	})
})

describe('missingNames', () => {
	test('accepts a bare name, a prefixed name, and a slash command, and reports prose-only mentions', () => {
		// Given a page that names three skills in code font in different forms and one only in prose
		const page = 'Run `create-plan`, `rpi:iterate-plan` or `/rpi:implement-plan`. Then teleport.'
		// Then only the prose-only skill is missing
		expect(missingNames(['create-plan', 'iterate-plan', 'implement-plan', 'teleport'], page)).toEqual(['teleport'])
	})
})
