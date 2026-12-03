import { sessionSelectSchema } from '@openlayer/db/tables/sessions'
import { describe, expect, test } from 'vitest'

import { ELECTRIC_ROW_PARSER } from '../src/electric-collection.ts'

const labels = [{ name: 'rpi:plan', title: 'plan' }]
const modelUsage = { 'claude-sonnet-4-5': { input_tokens: 1, output_tokens: 2 } }

// Electric sends each jsonb cell as its JSON text; a legacy row's text is a JSON string holding JSON.
const electricCell = (stored: unknown) => JSON.stringify(stored)

describe('Electric jsonb cells', () => {
	test('a real jsonb array reaches app code unchanged', () => {
		expect(ELECTRIC_ROW_PARSER.jsonb(electricCell(labels))).toEqual(labels)
	})

	test('a legacy string-encoded object or array reaches app code decoded', () => {
		expect(ELECTRIC_ROW_PARSER.jsonb(electricCell(JSON.stringify(labels)))).toEqual(labels)
		expect(ELECTRIC_ROW_PARSER.jsonb(electricCell(JSON.stringify(modelUsage)))).toEqual(modelUsage)
	})

	test('a genuine string scalar stays a string, even when it looks like a JSON number', () => {
		expect(ELECTRIC_ROW_PARSER.jsonb(electricCell('draft'))).toBe('draft')
		expect(ELECTRIC_ROW_PARSER.jsonb(electricCell('42'))).toBe('42')
	})
})

describe('query fallback session rows', () => {
	test('legacy string-encoded labels and model usage parse to objects', () => {
		const row = sessionSelectSchema.partial().parse({
			labels: JSON.stringify(labels),
			model_usage: JSON.stringify(modelUsage),
		})

		expect(row.labels).toEqual(labels)
		expect(row.model_usage).toEqual(modelUsage)
	})
})
