import { describe, expect, test } from 'vitest'

import { findUnreachedWorkspaces, type WorkspaceManifest } from './check-orphans'

const workspace = (name: string, dependencyNames: string[] = []): WorkspaceManifest => ({
	name,
	directory: `packages/${name}`,
	dependencyNames,
})

describe('findUnreachedWorkspaces', () => {
	test('a workspace reached only through another workspace is not an orphan', () => {
		// Given app -> lib -> util, and an unused leaf with an external dependency
		const workspaces = [
			workspace('app', ['lib', 'react']),
			workspace('lib', ['util']),
			workspace('util'),
			workspace('leaf', ['lib']),
		]
		// When the walk starts at app, then only leaf is unreached, even though leaf depends on lib
		expect(findUnreachedWorkspaces(workspaces, ['app']).map((w) => w.name)).toEqual(['leaf'])
	})

	test('a dependency cycle terminates', () => {
		const workspaces = [workspace('a', ['b']), workspace('b', ['a']), workspace('c')]
		expect(findUnreachedWorkspaces(workspaces, ['a']).map((w) => w.name)).toEqual(['c'])
	})

	test('a root that is not a workspace is an error, so a renamed app cannot silently orphan its tree', () => {
		expect(() => findUnreachedWorkspaces([workspace('a')], ['gone'])).toThrow('gone')
	})
})
