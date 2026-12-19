/** Helpers the tmux and Rex backends share. */

export interface Size {
	columns: number
	rows: number
}

export interface LaunchOptions {
	/** Names the run; the handle is `<backend>-<id>`. */
	id: string
	cwd: string
	/** The program and its arguments. The first entry must be an absolute path for Rex. */
	command: string[]
	environment: Record<string, string>
	size: Size
}

/** One running TUI in a terminal the driver owns. */
export interface Terminal {
	readonly handle: string
	/** Sends one key spec: a key name (`Enter`, `C-p`) or literal text (`]]`). */
	send: (spec: string) => Promise<void>
	/** Types text exactly, with no key names. */
	type: (text: string) => Promise<void>
	/** Pastes text as a terminal paste, bracketed when the TUI asked for it. */
	paste: (text: string) => Promise<void>
	/** The visible screen as trimmed lines, kitty image cells blanked. */
	capture: () => Promise<string[]>
	size: () => Promise<Size>
	/** The exit code once the TUI has exited, otherwise undefined. */
	exitStatus: () => Promise<number | undefined>
	/** Ends the TUI and removes the terminal. */
	stop: () => Promise<void>
}

export type KeySpec =
	| { kind: 'key'; name: KeyName }
	| { kind: 'shift-enter' }
	| { kind: 'chord'; modifier: 'ctrl' | 'alt'; key: string }
	| { kind: 'text'; text: string }

const KEY_NAMES = [
	'Enter',
	'Escape',
	'Tab',
	'BSpace',
	'Up',
	'Down',
	'Left',
	'Right',
	'PageUp',
	'PageDown',
	'Home',
	'End',
] as const
type KeyName = (typeof KEY_NAMES)[number]

/** Reads a key spec in tmux notation, the one journey.ts and docs/keys.md use. */
export function parseKeySpec(spec: string): KeySpec {
	if ((KEY_NAMES as readonly string[]).includes(spec)) return { kind: 'key', name: spec as KeyName }
	if (spec === 'S-Enter') return { kind: 'shift-enter' }
	const chord = /^([CM])-(.)$/u.exec(spec)
	if (chord?.[1] && chord[2]) return { kind: 'chord', modifier: chord[1] === 'C' ? 'ctrl' : 'alt', key: chord[2] }
	return { kind: 'text', text: spec }
}

// Kitty Unicode placeholders: U+10EEEE cells followed by row/column diacritics.
const KITTY_PLACEHOLDER = /\u{10EEEE}\p{M}*/gu

/** Turns a screen capture into trimmed lines without image placeholder cells. */
export function parseCapture(raw: string): string[] {
	const lines = raw
		.replace(KITTY_PLACEHOLDER, ' ')
		.split('\n')
		.map((line) => line.replace(/\s+$/u, ''))
	while (lines.length > 0 && lines.at(-1) === '') lines.pop()
	return lines
}

export async function run(
	command: string[],
	options: { cwd?: string; allowFailure?: boolean; stdin?: string } = {},
): Promise<string> {
	const child = Bun.spawn(command, {
		cwd: options.cwd,
		stdin: options.stdin === undefined ? 'ignore' : new TextEncoder().encode(options.stdin),
		stdout: 'pipe',
		stderr: 'pipe',
	})
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	if (code !== 0 && !options.allowFailure)
		throw new Error(`${command.slice(0, 3).join(' ')} failed (${code}): ${stderr.trim()}`)
	return stdout
}
