import { describe, expect, test } from 'vitest'

import {
	getOpenlayerCliInstallCommand,
	getOpenlayerCliNpxCommand,
	getOpenlayerCliTarget,
	isOpenlayerCliStage,
} from './openlayer-cli'

describe('openlayer CLI targets', () => {
	test.each([
		['prod', '@openlayer/cli@latest', null],
		['local', '@openlayer/cli@dev', '--local'],
	] as const)('maps %s to its package and environment flag', (stage, packageSpecifier, flag) => {
		expect(getOpenlayerCliTarget(stage)).toEqual({ packageSpecifier, environmentFlag: flag })
	})

	test('builds install and npx commands from the shared package mapping', () => {
		expect(getOpenlayerCliInstallCommand('prod')).toBe('npm install -g @openlayer/cli@latest')
		expect(getOpenlayerCliNpxCommand('local', 'agents auth')).toBe('npx @openlayer/cli@dev agents auth')
	})

	test('recognizes only supported stages', () => {
		expect(isOpenlayerCliStage('prod')).toBe(true)
		expect(isOpenlayerCliStage('preview')).toBe(false)
		expect(isOpenlayerCliStage(undefined)).toBe(false)
	})
})
