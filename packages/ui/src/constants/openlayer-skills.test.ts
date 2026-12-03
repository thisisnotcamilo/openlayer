import { describe, expect, test } from 'vitest'

import { OPENLAYER_SLASH_COMMANDS } from './openlayer-skills'

describe('openlayer slash commands', () => {
	test('includes the standalone show-me skill', () => {
		expect(OPENLAYER_SLASH_COMMANDS).toContainEqual({
			name: '/hl:show-me',
			source: 'bundled',
		})
	})

	test('includes the orchestrate skill', () => {
		expect(OPENLAYER_SLASH_COMMANDS).toContainEqual({
			name: '/hl:orchestrate',
			source: 'bundled',
		})
	})

	test('includes the teleport skill', () => {
		expect(OPENLAYER_SLASH_COMMANDS).toContainEqual({
			name: '/hl:teleport',
			source: 'bundled',
		})
	})
})
