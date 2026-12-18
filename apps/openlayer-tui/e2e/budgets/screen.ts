/**
 * The smallest terminal screen that reads ratatui's output: its diff writes runs of text at
 * absolute cursor positions (`CSI row;col H`) and skips cells that did not change, so the raw
 * bytes never hold a row's whole text. Colors and modes are dropped. Queries and kitty graphics
 * go to `onControl`, which plays the terminal's side (`kitty-terminal.ts`). Every character is
 * one cell wide, and combining marks (a kitty placeholder's row and column diacritics) take
 * none.
 * shortcut: no wide characters, scrolling, or relative cursor moves; a frame with emoji or CJK
 * would misplace the rest of its row. Upgrade to a real emulator if the fixtures grow them.
 */

/** A control sequence the screen does not draw: a CSI, or a string (APC, DCS, OSC) body. */
export type Control =
	| { kind: 'csi'; prefix: string; params: string; intermediates: string; final: string }
	| { kind: 'apc' | 'dcs' | 'osc'; body: string }

const CSI = /\u001b\[([?>=]?)([\d;]*)([ -/]*)([@-~])/uy
const COMBINING = /\p{M}/u

/** The string an escape opens: `ESC _` an APC, `ESC P` a DCS, `ESC ]` an OSC. */
function stringKind(introducer: string): 'apc' | 'dcs' | 'osc' | undefined {
	switch (introducer) {
		case '_':
			return 'apc'
		case 'P':
			return 'dcs'
		case ']':
			return 'osc'
		default:
			return undefined
	}
}

export class Screen {
	private readonly cells: string[][]
	private row = 0
	private col = 0
	private pending = ''

	constructor(
		private readonly columns: number,
		private readonly rows: number,
		private readonly onControl: (control: Control) => void = () => {},
	) {
		this.cells = Array.from({ length: rows }, () => Array<string>(columns).fill(' '))
	}

	feed(text: string) {
		const input = this.pending + text
		this.pending = ''
		let i = 0
		while (i < input.length) {
			const ch = input[i] as string
			if (ch === '\u001b') {
				const next = input[i + 1]
				if (next === undefined) {
					this.pending = input.slice(i)
					return
				}
				const kind = stringKind(next)
				if (kind) {
					// Ends at ST, or BEL for OSC; a kitty upload chunk is one 4 KB string.
					const st = input.indexOf('\u001b\\', i + 2)
					const bel = kind === 'osc' ? input.indexOf('\u0007', i + 2) : -1
					const end = bel !== -1 && (st === -1 || bel < st) ? bel : st
					if (end === -1) {
						this.pending = input.slice(i)
						return
					}
					this.onControl({ kind, body: input.slice(i + 2, end) })
					i = end + (end === bel ? 1 : 2)
					continue
				}
				if (next === '[') {
					CSI.lastIndex = i
					const csi = CSI.exec(input)
					if (!csi) {
						// An escape split across two reads; finish it with the next one.
						this.pending = input.slice(i)
						return
					}
					const [whole, prefix = '', params = '', intermediates = '', final = ''] = csi
					if (prefix === '' && final === 'H') {
						const [row, col] = params.split(';').map((n) => Number(n || 1))
						this.row = Math.min(this.rows, row ?? 1) - 1
						this.col = Math.min(this.columns, col ?? 1) - 1
					} else if (prefix === '' && final === 'J' && params === '2') {
						for (const line of this.cells) line.fill(' ')
					} else {
						this.onControl({ kind: 'csi', prefix, params, intermediates, final })
					}
					i += whole.length
					continue
				}
				// A two-byte escape such as a charset designation's first half.
				i += next === '(' || next === ')' ? 3 : 2
				continue
			}
			const code = ch.codePointAt(0) ?? 0
			const char = String.fromCodePoint(code)
			i += char.length
			if (code === 0x0d) this.col = 0
			else if (code === 0x0a) this.row = Math.min(this.rows - 1, this.row + 1)
			else if (code >= 0x20 && !COMBINING.test(char)) {
				const line = this.cells[this.row]
				if (line && this.col < this.columns) line[this.col] = char
				this.col++
			}
		}
	}

	text(): string {
		return this.cells.map((line) => line.join('').trimEnd()).join('\n')
	}
}
