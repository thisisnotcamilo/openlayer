import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readInstanceEnv } from './instance-env'

const repos: string[] = []
function repoWith(instanceEnv: string | null): string {
	const repo = mkdtempSync(join(tmpdir(), 'instance-env-'))
	repos.push(repo)
	mkdirSync(join(repo, 'deploy'))
	if (instanceEnv !== null) writeFileSync(join(repo, 'deploy/instance.env'), instanceEnv)
	return repo
}
afterEach(() => repos.splice(0).forEach((repo) => rmSync(repo, { recursive: true, force: true })))

describe('readInstanceEnv', () => {
	test('returns the requested values', () => {
		// Given an instance.env with comments and more values than requested
		const repo = repoWith('# bridge\nOPENLAYER_BRIDGE_SUBNET=10.0.100.0/24\nOPENLAYER_VM=openlayer\n')
		// When one value is requested, then only it comes back
		expect(readInstanceEnv(repo, ['OPENLAYER_BRIDGE_SUBNET'])).toEqual({ OPENLAYER_BRIDGE_SUBNET: '10.0.100.0/24' })
	})

	test('rejects a value that is missing or still a placeholder', () => {
		// Given an instance.env copied from the example without filling in the LAN
		const repo = repoWith('OPENLAYER_LAN_CIDR=<lan-cidr>\n')
		// Then both the placeholder and the absent value name the key to set
		expect(() => readInstanceEnv(repo, ['OPENLAYER_LAN_CIDR'])).toThrow('set OPENLAYER_LAN_CIDR')
		expect(() => readInstanceEnv(repo, ['OPENLAYER_VM'])).toThrow('set OPENLAYER_VM')
	})

	test('points at the example when the file is absent', () => {
		// Given a fresh checkout without deploy/instance.env, then the error says how to create it
		expect(() => readInstanceEnv(repoWith(null), ['OPENLAYER_VM'])).toThrow('copy instance.env.example')
	})
})
