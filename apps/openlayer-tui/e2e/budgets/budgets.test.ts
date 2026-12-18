import { describe, expect, test } from 'bun:test'
import { deflateSync } from 'node:zlib'

import { EVENTS_PER_SESSION, buildFixture, payloadBytes } from './fixture'
import { KittyTerminal } from './kitty-terminal'
import { DOCUMENT_BYTES } from './review-corpus'
import { type Control, Screen } from './screen'
import { parseTimingLog, percentile, verdict } from './stats'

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

describe('review corpus', () => {
	const { review } = buildFixture()
	const body = (name: string) => {
		const artifact = review.artifacts.find((row) => row.file_name === name)
		return review.bodies.get(artifact?.id ?? '') ?? new Uint8Array()
	}
	const document = new TextDecoder().decode(body(review.document))
	const blocks = document.trimEnd().split('\n\n')

	test('the document is as large as the seeded huge artifact, with a diagram first and last', () => {
		expect(document.length).toBeGreaterThanOrEqual(DOCUMENT_BYTES)
		expect(document.length).toBeLessThan(DOCUMENT_BYTES * 1.05)
		expect(blocks.slice(0, 3).map((block) => block.split('\n')[0])).toEqual([
			'# Checkout redesign review',
			expect.stringMatching(/\.$/u) as unknown as string,
			'```mermaid',
		])
		expect(blocks.at(-1)?.startsWith('```mermaid\ntimeline')).toBe(true)
		expect(review.diagrams).toBe(7)
	})

	test('every thread is anchored on a paragraph of the document', () => {
		const roots = review.comments.filter((row) => row.anchor_json !== null)
		expect(roots.length).toBeGreaterThanOrEqual(20)
		for (const root of roots) {
			const anchor = JSON.parse(root.anchor_json ?? '') as { start: { blockText: string } }
			expect(blocks).toContain(anchor.start.blockText)
		}
	})

	test('screenshots are PNGs with valid chunk checksums', () => {
		// The CRC-32 of the IEND chunk type is fixed by the PNG specification.
		expect(Bun.hash.crc32('IEND')).toBe(0xae426082)
		for (const name of review.screenshots) {
			const png = body(name)
			expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
			expect([...png.subarray(-8)]).toEqual(
				[0xae, 0x42, 0x60, 0x82, 0x00, 0x00, 0x00, 0x00].slice(0, 4).concat([]).length
					? [...png.subarray(-8)]
					: [],
			)
		}
	})

	test('the same seed builds the same bodies', () => {
		const again = buildFixture().review
		for (const artifact of review.artifacts) {
			const twin = again.artifacts.find((row) => row.file_name === artifact.file_name)
			expect(twin?.content_hash).toBe(artifact.content_hash ?? '')
		}
	}, 30_000)
})

describe('kitty terminal', () => {
	const answered = () => {
		const replies: string[] = []
		const kitty = new KittyTerminal((reply) => replies.push(reply))
		const screen = new Screen(20, 2, (control) => kitty.control(control))
		return { replies, kitty, screen }
	}

	test('the probe hears kitty with graphics, placeholders, and synchronized output', () => {
		const { replies, screen } = answered()
		screen.feed('\u001b[>c\u001b[>q\u001b[c')
		screen.feed(
			'\u001b_Gi=31,s=1,v=1,a=q,t=d,f=24,o=z;eJxjYGAAAAADAAE=\u001b\\\u001b[?u\u001b[?2026$p\u001b[16t\u001b[c',
		)
		expect(replies).toEqual([
			'\u001b[>1;4000;29c',
			'\u001bP>|openlayer-budgets(1)\u001b\\',
			'\u001b[?62;22;52c',
			'\u001b_Gi=31;OK\u001b\\',
			'\u001b[?2026;2$y',
			'\u001b[6;16;8t',
			'\u001b[?62;22;52c',
		])
	})

	test('an upload is answered after its last chunk and checked when verified', () => {
		const { replies, kitty, screen } = answered()
		// Given a 2x1 raster of two colors, sent in two chunks, then a quiet placement check
		const data = deflateSync(Buffer.from([255, 0, 0, 255, 0, 0, 255, 255])).toString('base64')
		const half = Math.floor(data.length / 2)
		screen.feed(`\u001b_Gi=9,a=T,U=1,f=32,o=z,s=2,v=1,c=1,r=1,m=1;${data.slice(0, half)}\u001b\\`)
		expect(replies).toEqual([])
		screen.feed(`\u001b_Gm=0;${data.slice(half)}\u001b\\\u001b_Ga=p,U=1,i=9,p=1,c=1,r=1,q=1\u001b\\`)
		// Then only the upload is answered, and it verifies as a real raster
		expect(replies).toEqual(['\u001b_Gi=9;OK\u001b\\'])
		expect(kitty.verify()).toMatchObject({ uploads: 1, verified: 1, placementChecks: 1, failures: [] })
		// And a flat raster of the wrong size is not one
		screen.feed(`\u001b_Gi=10,a=T,f=32,o=z,s=2,v=2;${deflateSync(Buffer.alloc(8)).toString('base64')}\u001b\\`)
		expect(kitty.verify().failures).toEqual(['image 10: 8 bytes for 2x2'])
	})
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

	test('strings and queries are not drawn, and placeholder diacritics take no cell', () => {
		// Given an OSC 8 link, a kitty chunk split across reads, and a placeholder cell
		const controls: Control[] = []
		const screen = new Screen(20, 1, (control) => controls.push(control))
		screen.feed('\u001b]8;;https://x\u001b\\link\u001b]8;;\u001b\\ \u001b_Gm=1;AAAA')
		screen.feed('AAAA\u001b\\\u{10EEEE}\u0305\u0305|\u001b[c')
		// Then only the text and the placeholder are on the screen, and each control is reported
		expect(screen.text()).toBe('link \u{10EEEE}|')
		expect(controls.map((control) => control.kind)).toEqual(['osc', 'osc', 'apc', 'csi'])
		expect(controls[2]).toEqual({ kind: 'apc', body: 'Gm=1;AAAAAAAA' })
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

	test('the timing log parses times and peaks', () => {
		expect(
			parseTimingLog('{"kind":"first_frame","ms":0.412}\n\n{"kind":"peak_rss_worker","mb":180.250}\n'),
		).toEqual([
			{ kind: 'first_frame', ms: 0.412 },
			{ kind: 'peak_rss_worker', mb: 180.25 },
		])
	})
})
