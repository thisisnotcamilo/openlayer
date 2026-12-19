import { describe, expect, test } from 'bun:test'

import {
	forwardedEnvironment,
	parseCapture,
	parseHandle,
	rexKey,
	screenMatches,
	shownSession,
	statusLine,
	tmuxKeyArguments,
	tmuxServerEnvironment,
} from '.'

describe('parseCapture', () => {
	test('Given a screen with trailing padding and blank rows, when parsed, then lines are trimmed and trailing blanks dropped', () => {
		expect(parseCapture('plan.md      \n  body  \n\n   \n')).toEqual(['plan.md', '  body'])
	})

	test('Given kitty Unicode placeholder cells with diacritics, when parsed, then each cell becomes one space and text around stays', () => {
		const cell = '\u{10EEEE}̅̍'
		expect(parseCapture(`|${cell}${cell}| mermaid`)).toEqual(['|  | mermaid'])
	})

	test('Given an empty capture, when parsed, then there are no lines', () => {
		expect(parseCapture('\n\n')).toEqual([])
	})
})

describe('statusLine', () => {
	test('Given blank rows under the status line, when read, then the last non-empty row is the status line', () => {
		expect(statusLine(['body', 'NORMAL plan.md 3/40', '  '])).toBe('NORMAL plan.md 3/40')
	})
})

describe('screenMatches', () => {
	test('Given a pattern spanning two rows, when matched as a regex, then rows are joined by newlines', () => {
		expect(screenMatches(['flowchart', 'mermaid'], /flowchart\nmermaid/)).toBe(true)
		expect(screenMatches(['flowchart', 'mermaid'], 'flowchart mermaid')).toBe(false)
	})
})

describe('key specs', () => {
	test('Given key names and text, when sent through tmux, then names stay unquoted and text is sent literally', () => {
		expect(tmuxKeyArguments('Enter')).toEqual(['Enter'])
		expect(tmuxKeyArguments(']]')).toEqual(['-l', ']]'])
		expect(tmuxKeyArguments('S')).toEqual(['-l', 'S'])
	})

	test('Given ctrl and meta chords, when sent through tmux, then they stay key names and longer text stays literal', () => {
		expect(tmuxKeyArguments('C-p')).toEqual(['C-p'])
		expect(tmuxKeyArguments('M-x')).toEqual(['M-x'])
		expect(tmuxKeyArguments('C-pane')).toEqual(['-l', 'C-pane'])
	})

	test('Given shift and enter, when sent, then each backend gets its own key name and other S- text stays text', () => {
		expect(tmuxKeyArguments('S-Enter')).toEqual(['S-Enter'])
		expect(rexKey('S-Enter')).toBe('shift+enter')
		expect(tmuxKeyArguments('S-Tab')).toEqual(['-l', 'S-Tab'])
	})

	test('Given the same specs, when sent through Rex, then they become Rex key names and text has no key', () => {
		expect(rexKey('BSpace')).toBe('backspace')
		expect(rexKey('PageDown')).toBe('page_down')
		expect(rexKey('C-p')).toBe('ctrl+p')
		expect(rexKey('M-x')).toBe('alt+x')
		expect(rexKey(']]')).toBeUndefined()
	})
})

describe('shownSession', () => {
	const sessions = [{ label: 'review' }, { label: 'plan - review' }, { label: 'notes' }, {}]

	test('Given the Rex window title, when read, then the session is the one it ends with, not the first one listed', () => {
		expect(shownSession('vim - notes', sessions)).toEqual({ label: 'notes' })
		expect(shownSession('vim - plan - review', sessions)).toEqual({ label: 'plan - review' })
		expect(shownSession('notes', sessions)).toEqual({ label: 'notes' })
	})

	test('Given a title that names no session, when read, then there is none', () => {
		expect(shownSession('my notes', sessions)).toBeUndefined()
		expect(shownSession('', sessions)).toBeUndefined()
	})
})

describe('parseHandle', () => {
	test('Given handles from start, when parsed, then the backend and id come back', () => {
		expect(parseHandle('tmux-3f9a1c')).toEqual({ backend: 'tmux', id: '3f9a1c' })
		expect(parseHandle('rex-journey')).toEqual({ backend: 'rex', id: 'journey' })
	})

	test('Given a string that is not a handle, when parsed, then it is refused', () => {
		expect(() => parseHandle('screen-1')).toThrow('not a run handle')
	})
})

describe('run environments', () => {
	const caller = {
		HOME: '/Users/me',
		PATH: '/usr/bin',
		OPENLAYER_HOME: '/Users/me/.openlayer/tui-zx',
		OPENLAYER_TUI_TIMING_LOG: '/tmp/timing.jsonl',
		PROD_API_ORIGIN: 'https://api.example',
		PROD_SYNC_ORIGIN: 'https://sync.example',
		DEVSTACK_ID: 'native-perf-benchmark',
		OPENLAYER_TEST_ELECTRIC_SECRET: 'from .env',
		AWS_SECRET_ACCESS_KEY: 'secret',
		UNSET: undefined,
	}

	test('Given a caller with prod origins and a devstack id from .env, when forwarded, then the TUI gets only what it reads at run time, not .env secrets, build-time origins, or the devstack id', () => {
		expect(forwardedEnvironment(caller)).toEqual({
			OPENLAYER_HOME: '/Users/me/.openlayer/tui-zx',
			OPENLAYER_TUI_TIMING_LOG: '/tmp/timing.jsonl',
		})
	})

	test('Given the same caller, when a tmux server starts, then it keeps only home, path, and locale, so no run variable leaks in unforwarded', () => {
		expect(tmuxServerEnvironment(caller)).toEqual(['HOME=/Users/me', 'PATH=/usr/bin'])
	})
})
