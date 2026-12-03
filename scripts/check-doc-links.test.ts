import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { findBrokenLinks, headingAnchors, relativeLinks } from './check-doc-links'

describe('headingAnchors', () => {
	test('matches the anchors GitHub gives headings', () => {
		const anchors = headingAnchors(
			['# `workspace.local.json` merge behavior', '## Name, DNS and TLS', '## Steps', '## Steps'].join('\n'),
		)
		expect([...anchors]).toEqual(['workspacelocaljson-merge-behavior', 'name-dns-and-tls', 'steps', 'steps-1'])
	})

	test('ignores lines inside code fences', () => {
		expect([...headingAnchors('```sh\n# a shell comment\n```\n# Real')]).toEqual(['real'])
	})
})

describe('relativeLinks', () => {
	test('skips URLs with a scheme and links inside code', () => {
		const markdown = '[a](guide/a.md#x) [b](https://example.com) [c](mailto:x@y.z) `[d](d.md)`'
		expect(relativeLinks(markdown)).toEqual(['guide/a.md#x'])
	})
})

describe('findBrokenLinks', () => {
	test('reports a missing file and a missing heading, and accepts a good link', () => {
		// Given a docs folder with one good link, one link to a missing file, and one to a missing heading
		const root = mkdtempSync(join(tmpdir(), 'doc-links-'))
		mkdirSync(join(root, 'docs'))
		writeFileSync(join(root, 'docs/target.md'), '# Present heading\n')
		writeFileSync(
			join(root, 'docs/index.md'),
			'[ok](target.md#present-heading) [gone](missing.md) [bad](target.md#absent)\n',
		)
		// And an app README with a link to a missing doc
		mkdirSync(join(root, 'apps/example'), { recursive: true })
		writeFileSync(join(root, 'apps/example/README.md'), '[guide](../../docs/gone.md)\n')
		// When the check runs, then only the three broken links are reported
		expect(findBrokenLinks(root)).toEqual([
			'apps/example/README.md: ../../docs/gone.md (no such file)',
			'docs/index.md: missing.md (no such file)',
			'docs/index.md: target.md#absent (no such heading)',
		])
	})
})
