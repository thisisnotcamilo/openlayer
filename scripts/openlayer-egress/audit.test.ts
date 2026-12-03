import { describe, expect, test } from 'vitest'

import { hostsIn, ruleFor } from './audit'

describe('hostsIn', () => {
	test('collects hosts from http, https and websocket URLs, lowercased', () => {
		const text = 'fetch("https://API.Anthropic.com/v1") ws://sync.tail1.ts.net:443 http://localhost:8700 mailto:a@b.c'
		expect([...hostsIn(text)].sort()).toEqual(['api.anthropic.com', 'localhost', 'sync.tail1.ts.net'])
	})
})

describe('ruleFor', () => {
	test('allows the egress allowlist and rejects vendor hosts', () => {
		expect(ruleFor('api.anthropic.com')?.verdict).toBe('allowed')
		expect(ruleFor('openlayer.tail1234.ts.net')?.verdict).toBe('allowed')
		expect(ruleFor('api.github.com')?.verdict).toBe('allowed')
		expect(ruleFor('img.logo.dev')).toBeNull()
		expect(ruleFor('api.stripe.com')).toBeNull()
	})

	test('matches a suffix rule only at a label boundary', () => {
		expect(ruleFor('evilgithub.com')).toBeNull()
		expect(ruleFor('notlinear.app')).toBeNull()
	})
})
