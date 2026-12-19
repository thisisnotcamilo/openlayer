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

export interface Terminal {
	readonly handle: string
	send: (spec: string) => Promise<void>
	type: (text: string) => Promise<void>
	paste: (text: string) => Promise<void>
	capture: () => Promise<string[]>
	size: () => Promise<Size>
	exitStatus: () => Promise<number | undefined>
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

export function parseKeySpec(spec: string): KeySpec {
	if ((KEY_NAMES as readonly string[]).includes(spec)) return { kind: 'key', name: spec as KeyName }
	if (spec === 'S-Enter') return { kind: 'shift-enter' }
	const chord = /^([CM])-(.)$/u.exec(spec)
	if (chord?.[1] && chord[2]) return { kind: 'chord', modifier: chord[1] === 'C' ? 'ctrl' : 'alt', key: chord[2] }
	return { kind: 'text', text: spec }
}

// Kitty Unicode placeholders: U+10EEEE cells followed by row/column diacritics.
const KITTY_PLACEHOLDER = /\u{10EEEE}\p{M}*/gu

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
