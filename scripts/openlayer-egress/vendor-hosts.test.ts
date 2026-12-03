import { afterAll, describe, expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { vendorHostMentions } from './vendor-hosts'

const repo = join(import.meta.dirname, '..', '..')

describe('vendor host guard', () => {
	test('no file in apps, packages or contracts names the removed identity vendor', () => {
		expect(vendorHostMentions(repo)).toEqual([])
	})

	describe('self-check', () => {
		const root = mkdtempSync(join(tmpdir(), 'vendor-hosts-'))
		afterAll(() => rmSync(root, { recursive: true, force: true }))

		test('finds the vendor host in a fixture file, and ignores dependencies and build output', () => {
			// Given a repository whose test fixture and whose dependencies name the vendor
			mkdirSync(join(root, 'apps/api/test/fixtures'), { recursive: true })
			mkdirSync(join(root, 'packages/ui/node_modules/sdk'), { recursive: true })
			mkdirSync(join(root, 'contracts/api/dist'), { recursive: true })
			writeFileSync(join(root, 'apps/api/test/fixtures/jwks.json'), '{"iss":"https://api.WorkOS.com/sso"}')
			writeFileSync(join(root, 'apps/api/src.ts'), "export const login = 'https://auth.example.authkit.app'\n")
			writeFileSync(join(root, 'packages/ui/node_modules/sdk/index.js'), 'https://api.workos.com')
			writeFileSync(join(root, 'contracts/api/dist/index.js'), 'https://api.workos.com')

			// Then the guard reports the two repository files and nothing else
			expect(vendorHostMentions(root)).toEqual([
				'apps/api/src.ts: authkit.app',
				'apps/api/test/fixtures/jwks.json: workos.com',
			])
		})
	})
})
