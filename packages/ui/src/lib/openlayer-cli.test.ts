import { describe, expect, test } from 'vitest'

import { getOpenlayerCliCommand, isOpenlayerCliStage } from './openlayer-cli'

describe('openlayer CLI targets', () => {
	test('runs the installed CLI in production and the source checkout locally', () => {
		expect(getOpenlayerCliCommand('prod', 'agents auth')).toBe('openlayer agents auth')
		expect(getOpenlayerCliCommand('local', 'agents auth')).toBe('bun apps/cli/src/index.ts agents auth')
	})

	test('recognizes only supported stages', () => {
		expect(isOpenlayerCliStage('prod')).toBe(true)
		expect(isOpenlayerCliStage('preview')).toBe(false)
		expect(isOpenlayerCliStage(undefined)).toBe(false)
	})
})
