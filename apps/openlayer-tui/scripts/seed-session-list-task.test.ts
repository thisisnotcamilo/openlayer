import { describe, expect, test } from 'bun:test'

import { buildSeedSql, buildSharedTaskSql, SEED_SESSIONS } from './seed-session-list-task'

const target = { taskId: 'task-1', ownerUserId: 'user-1' }

const valueRows = (sql: string) => sql.split('\n').filter((line) => line.startsWith("('"))

describe('buildSeedSql', () => {
	test('each fork points at the id of the session it names, inserted in the same statement', () => {
		// Given the seeded sessions, some forked from others by index
		const rows = valueRows(buildSeedSql(SEED_SESSIONS, target, '/work', 1_800_000_000_000))
		const id = (row: string) => row.slice(2, 38)
		// Then every fork's third value is the id of the row at its `fork` index
		SEED_SESSIONS.forEach((session, index) => {
			const forkedFrom = rows[index]?.split(', ')[2]
			if (session.fork === undefined) expect(forkedFrom).toBe('null')
			else expect(forkedFrom).toBe(`'${id(rows[session.fork] ?? '')}'`)
		})
	})

	test('ids are UUID v7, which the API contract requires for every id it takes', () => {
		const rows = valueRows(buildSeedSql(SEED_SESSIONS.slice(0, 2), target, '/work', 0))
		for (const row of rows) expect(row.slice(2, 38)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/)
	})

	test('sessions are last active one minute apart, newest first, so the list order is known', () => {
		const rows = valueRows(buildSeedSql(SEED_SESSIONS.slice(0, 3), target, '/work', 1_800_000_000_000))
		expect(rows.map((row) => Number(row.split(', ')[14]))).toEqual([
			1_800_000_000_000, 1_799_999_940_000, 1_799_999_880_000,
		])
	})

	test('a session with no token report stores null, not zero, so the bar shows no context', () => {
		const rows = valueRows(
			buildSeedSql([{ title: 't', status: 'ready_for_input', tokens: null }], target, '/work', 0),
		)
		expect(rows[0]?.split(', ')[15]).toBe('null')
	})
})

describe('buildSharedTaskSql', () => {
	test('the viewer gets an edit grant and an override that differs from the task', () => {
		const sql = buildSharedTaskSql('viewer', 'owner', '/work', 0)
		expect(sql).toContain("'viewer', 'owner', 'edit', 'owner'")
		expect(sql).toMatch(/'owner', 'owner', 'prd_tdd', 'never', '\/work', true, false\)/)
		expect(sql).toMatch(/values \('[^']+', 'viewer', false, true\)/)
		expect(sql).not.toContain('update tasks')
	})
})
