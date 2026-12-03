import { daemonSessionsVisibleTo, taskSharedRowsVisibleTo } from '@openlayer/db/authz'
import { sessions } from '@openlayer/db/tables/sessions'
import { describe, expect, test } from 'vitest'

import { applyWhereToUrl } from '../src/lib/where-builder'

const auth = { userId: 'user-123', hostId: 'host-789' }

function shapeUrl(rule: Parameters<typeof applyWhereToUrl>[1]): URL {
	const url = new URL('http://electric.test/v1/shape?table=sessions')
	applyWhereToUrl(url, rule)
	return url
}

describe('applyWhereToUrl', () => {
	test('sends every placeholder of the rule as a 1-indexed param', () => {
		// Given the daemon session rule, which carries user, host, and creator values
		const url = shapeUrl(daemonSessionsVisibleTo(auth))

		// Then each $n in the where text has a params[n] holding its value
		const where = url.searchParams.get('where') ?? ''
		const placeholders = [...where.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]))
		expect(placeholders.length).toBeGreaterThan(0)
		for (const index of placeholders) {
			expect(url.searchParams.has(`params[${index}]`)).toBe(true)
		}
		expect(url.searchParams.has(`params[${Math.max(...placeholders) + 1}]`)).toBe(false)
		expect(url.searchParams.getAll('params[1]')).toEqual([auth.userId])
	})

	test('names columns without a table qualifier, which Electric rejects', () => {
		const where = shapeUrl(taskSharedRowsVisibleTo(sessions, auth)).searchParams.get('where') ?? ''

		expect(where).toContain('"task_user_acl"')
		expect(where).not.toMatch(/"\w+"\."\w+"/)
	})

	test('keeps an injection payload in the params, out of the where text', () => {
		const payload = "' OR 1=1) --"

		const url = shapeUrl(taskSharedRowsVisibleTo(sessions, { userId: payload }))

		expect(url.searchParams.get('where')).not.toContain(payload)
		expect([...url.searchParams.values()]).toContain(payload)
	})
})
