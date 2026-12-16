import { describe, expect, test } from 'bun:test'

import { EVENTS_PER_SESSION, buildFixture, payloadBytes } from './fixture'
import { Screen } from './screen'
import { parseTimingLog, peakRssMb, percentile, verdict } from './stats'

describe('fixture', () => {
	const fixture = buildFixture()
	const large = fixture.events.get(fixture.large) ?? []
	const oneTurn = fixture.events.get(fixture.oneTurn) ?? []
	const rootUserMessages = (rows: typeof large) =>
		rows.filter((row) => row.event_type === 'message' && row.role === 'user').length

	test('the large session is the production p90 of ADR 0005, with the spike size spread', () => {
		// Given the seeded fixture, then the large session has 1,500 events and about 4 MB
		expect(large).toHaveLength(EVENTS_PER_SESSION)
		expect(payloadBytes(large)).toBeGreaterThan(3_500_000)
		expect(payloadBytes(large)).toBeLessThan(4_500_000)
		// And its events run from tens of bytes to tens of kilobytes, over many turns
		const sizes = large.map((row) => payloadBytes([row]))
		expect(Math.min(...sizes)).toBeLessThan(100)
		expect(Math.max(...sizes)).toBeGreaterThan(30_000)
		expect(rootUserMessages(large)).toBeGreaterThan(100)
	})

	test('the one-turn session holds the same bytes under a single root user message', () => {
		expect(oneTurn).toHaveLength(EVENTS_PER_SESSION)
		expect(payloadBytes(oneTurn)).toBe(payloadBytes(large))
		expect(rootUserMessages(oneTurn)).toBe(1)
		expect(oneTurn[0]?.role).toBe('user')
	})

	test('the same seed builds the same rows, so both CI runners measure the same bytes', () => {
		const rebuilt = buildFixture()
		expect(JSON.stringify(rebuilt.events.get(rebuilt.large))).toBe(JSON.stringify(large))
		// A full 4 MB build took over 4 s on the hosted macOS runner, near the 5 s default.
	}, 30_000)
})

describe('screen', () => {
	test('a ratatui diff that skips unchanged cells reads as whole rows', () => {
		// Given a first frame, then a diff that rewrites only the words that changed in row 3
		const screen = new Screen(40, 4)
		screen.feed('\u001b[?1049h\u001b[1;1H\u001b[1mopenlayer\u001b[22m\u001b[3;3HLoading sessions…\u001b[4;1H? keys')
		screen.feed('\u001b[3;3H\u001b[39;49mRunning\u001b[3;11H One-tur')
		// When the diff's escape is split across two reads
		screen.feed('n\u001b[3;')
		screen.feed('21Hsession  ')
		// Then the screen shows the new row whole
		expect(screen.text().split('\n')).toEqual(['openlayer', '', '  Running  One-turn session', '? keys'])
	})
})

describe('stats', () => {
	test('percentiles are nearest rank', () => {
		const samples = Array.from({ length: 200 }, (_, i) => i + 1)
		expect(percentile(samples, 50)).toBe(100)
		expect(percentile(samples, 99)).toBe(198)
		expect(percentile([7], 95)).toBe(7)
	})

	test('a verdict fails when any gate is over its budget', () => {
		const samples = [...Array<number>(99).fill(2), 40]
		const v = verdict('keypress to frame', 'one key', samples, [
			{ label: 'p99', budget: 16 },
			{ label: 'max', budget: 33 },
		])
		expect(v.gates.map((gate) => gate.value)).toEqual([2, 40])
		expect(v.pass).toBe(false)
	})

	test('the timing log and both /usr/bin/time formats parse', () => {
		expect(parseTimingLog('{"kind":"first_frame","ms":0.412}\n\n{"kind":"key_to_frame","ms":3.000}\n')).toEqual([
			{ kind: 'first_frame', ms: 0.412 },
			{ kind: 'key_to_frame', ms: 3 },
		])
		expect(peakRssMb('        0.51 real\n            32768000  maximum resident set size\n')).toBeCloseTo(31.25)
		expect(peakRssMb('\tMaximum resident set size (kbytes): 32000\n')).toBeCloseTo(31.25)
		expect(() => peakRssMb('nothing here')).toThrow()
	})
})
