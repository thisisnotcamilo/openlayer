import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { startsPendingRow } from './devstack-journey'

/** The screen rows of a snapshot the view's own tests keep up to date. */
async function snapshot(name: string): Promise<string[]> {
	const file = join(
		import.meta.dir,
		'../src/view/tests/snapshots',
		`openlayer_tui__view__tests__composed__${name}.snap`,
	)
	const text = await Bun.file(file).text()
	return [...text.matchAll(/^"(.*)"$/gmu)].map((match) => match[1] ?? '')
}

describe('startsPendingRow', () => {
	test('Given a transcript with three unconfirmed sends, the cursor on the last, then only the row each starts on matches', async () => {
		const rows = await snapshot('session_screen_says_where_each_unconfirmed_send_stands')
		expect(rows.filter(startsPendingRow).map((row) => row.trim())).toEqual([
			'› Still posting',
			'› Accepted, no row yet',
			'▌3   › Never reached the server',
		])
	})

	test('Given saved rows, an approval, and a queue, then no row matches', async () => {
		const rows = await snapshot('session_screen_shows_turns_the_approval_bar_and_the_queue_under_header_and_status')
		expect(rows.length).toBe(24)
		expect(rows.filter(startsPendingRow)).toEqual([])
	})

	test('Given the line numbers off, then a pending row matches with and without the cursor bar', () => {
		expect(startsPendingRow('  › Still posting')).toBe(true)
		expect(startsPendingRow('▌ › Still posting')).toBe(true)
		expect(startsPendingRow('  Reads 5 › 4')).toBe(false)
	})
})
