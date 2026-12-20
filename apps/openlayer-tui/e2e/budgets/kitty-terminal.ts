/**
 * Plays kitty's side of the probe and of its graphics for a pty with no terminal (ADR 0018). `verify` stops
 * a sample whose image never rendered from passing. The kitty keyboard query and XTGETTCAP go unanswered,
 * so keys stay legacy bytes.
 */
import { inflateSync } from 'node:zlib'

import type { Control } from './screen'

/** The cell size in pixels the terminal reports: Rex's 8x16. */
const CELL_PX = { width: 8, height: 16 }

type Upload = { id: number; keys: Map<string, string>; chunks: string[] }

export type GraphicsStats = {
	uploads: number
	verified: number
	bytes: number
	placementChecks: number
	failures: string[]
}

const parseKeys = (keys: string) =>
	new Map(
		keys.split(',').flatMap((pair) => {
			const [key, value] = pair.split('=')
			return key && value !== undefined ? [[key, value] as [string, string]] : []
		}),
	)

export class KittyTerminal {
	private upload: Upload | undefined
	private finished: Upload[] = []
	private readonly stats: GraphicsStats = { uploads: 0, verified: 0, bytes: 0, placementChecks: 0, failures: [] }

	constructor(private readonly reply: (bytes: string) => void) {}

	control(control: Control) {
		if (control.kind === 'csi') return this.csi(control)
		if (control.kind === 'apc' && control.body.startsWith('G')) this.graphics(control.body.slice(1))
	}

	private csi({ prefix, params, intermediates, final }: Extract<Control, { kind: 'csi' }>) {
		if (prefix === '' && final === 'c') this.reply('\u001b[?62;22;52c')
		else if (prefix === '>' && final === 'c') this.reply('\u001b[>1;4000;29c')
		else if (prefix === '>' && final === 'q') this.reply('\u001bP>|openlayer-budgets(1)\u001b\\')
		else if (prefix === '?' && intermediates === '$' && final === 'p' && params === '2026') {
			this.reply('\u001b[?2026;2$y')
		} else if (prefix === '' && final === 't' && params === '16') {
			this.reply(`\u001b[6;${CELL_PX.height};${CELL_PX.width}t`)
		}
	}

	private graphics(body: string) {
		const semicolon = body.indexOf(';')
		const keys = parseKeys(semicolon === -1 ? body : body.slice(0, semicolon))
		const payload = semicolon === -1 ? '' : body.slice(semicolon + 1)
		const action = keys.get('a')
		if (action === 'q') return this.answer(keys)
		if (action === 'p') {
			this.stats.placementChecks++
			return this.answer(keys)
		}
		if (action === 'd') return
		// A continuation chunk carries only `m` (and `q`); it belongs to the open upload.
		const upload =
			action === undefined && this.upload ? this.upload : { id: Number(keys.get('i')), keys, chunks: [] }
		this.upload = upload
		upload.chunks.push(payload)
		this.stats.bytes += payload.length
		if (keys.get('m') === '1') return
		this.upload = undefined
		this.answer(upload.keys)
		if (upload.keys.get('f') === '32' && upload.keys.get('o') === 'z') {
			this.stats.uploads++
			this.finished.push(upload)
		}
	}

	private answer(keys: Map<string, string>) {
		if (Number(keys.get('q') ?? 0) > 0) return
		this.reply(`\u001b_Gi=${keys.get('i')};OK\u001b\\`)
	}

	get uploads() {
		return this.stats.uploads
	}

	verify(): GraphicsStats {
		for (const upload of this.finished) {
			const [width, height] = [Number(upload.keys.get('s')), Number(upload.keys.get('v'))]
			try {
				const rgba = inflateSync(Buffer.from(upload.chunks.join(''), 'base64'))
				let flat = true
				for (let at = 4; flat && at < rgba.length; at++) flat = rgba[at] === rgba[at % 4]
				if (rgba.length !== width * height * 4) {
					this.stats.failures.push(`image ${upload.id}: ${rgba.length} bytes for ${width}x${height}`)
				} else if (flat) {
					this.stats.failures.push(`image ${upload.id}: one flat color`)
				} else {
					this.stats.verified++
				}
			} catch (error) {
				this.stats.failures.push(
					`image ${upload.id}: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
		}
		this.finished = []
		return { ...this.stats, failures: [...this.stats.failures] }
	}
}
