/**
 * The smallest terminal screen that reads ratatui's output: its diff writes runs of text at
 * absolute cursor positions (`CSI row;col H`) and skips cells that did not change, so the raw
 * bytes never hold a row's whole text. Colors, modes, and queries are dropped. Every character is
 * one cell wide.
 * shortcut: no wide characters, scrolling, or relative cursor moves; a frame with emoji or CJK
 * would misplace the rest of its row. Upgrade to a real emulator if the fixtures grow them.
 */
export class Screen {
	private readonly cells: string[][]
	private row = 0
	private col = 0
	private pending = ''

	constructor(
		private readonly columns: number,
		private readonly rows: number,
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
				const sequence = /^\u001b(?:\[([?>=]?)([\d;]*)([ -/]*)([@-~])|[()][\dA-Za-z]|[^[()])/u.exec(
					input.slice(i),
				)
				if (!sequence) {
					// An escape split across two reads; finish it with the next one.
					this.pending = input.slice(i)
					return
				}
				const [whole, prefix, params, , final] = sequence
				if (prefix === '' && final === 'H') {
					const [row, col] = (params ?? '').split(';').map((n) => Number(n || 1))
					this.row = Math.min(this.rows, row ?? 1) - 1
					this.col = Math.min(this.columns, col ?? 1) - 1
				} else if (prefix === '' && final === 'J' && params === '2') {
					for (const line of this.cells) line.fill(' ')
				}
				i += whole.length
				continue
			}
			const code = ch.codePointAt(0) ?? 0
			const char = String.fromCodePoint(code)
			i += char.length
			if (code === 0x0d) this.col = 0
			else if (code === 0x0a) this.row = Math.min(this.rows - 1, this.row + 1)
			else if (code >= 0x20) {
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
