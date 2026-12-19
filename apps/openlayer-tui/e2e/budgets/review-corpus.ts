/**
 * The slice B review corpus of ADR 0018, synthetic and seeded: one large markdown document with
 * threads, Mermaid diagrams, screenshots, and mockup embeds; two tall HTML mockups, one with a
 * script; and three screenshots. Every body lives in object storage, so the TUI reads it through
 * `uploads.downloadUrl` and a GET, as for an S3 artifact.
 *
 * The document is about the size of the 1.86 MB "huge" artifact of the dev database seed, the
 * largest the open budget names (ADR 0016). Its first screen holds a diagram and its last block
 * is one, so opening it and `G` each ask for a diagram the reader is looking at.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'

import type { Rng, Row, Schema } from './fixture'

export const DOCUMENT_BYTES = 1_900_000

const LOCAL_CORPUS = join(import.meta.dir, '../../corpus/local')
const MOCKUPS = join(import.meta.dir, 'corpus')

export type ReviewCorpus = {
	artifacts: Row[]
	comments: Row[]
	/** Artifact id to the bytes its download URL serves. */
	bodies: Map<string, Uint8Array>
	/** File names; the list shows the document first, then the mockups, then the screenshots. */
	document: string
	mockups: [string, string]
	screenshots: string[]
	/** The document's Mermaid fences, in order. */
	diagrams: number
}

const schema = (columns: Record<string, string>): Schema =>
	Object.fromEntries(Object.entries(columns).map(([name, type]) => [name, { type }]))

export const REVIEW_SCHEMAS = {
	artifacts: schema({
		id: 'uuid',
		task_id: 'uuid',
		file_name: 'text',
		storage_type: 'text',
		content: 'text',
		content_hash: 'text',
		last_updated_at: 'int8',
		is_deleted: 'bool',
		resource_owner_user_id: 'text',
	}),
	artifact_comments: schema({
		id: 'uuid',
		artifact_id: 'uuid',
		task_id: 'uuid',
		reply_to_comment_id: 'uuid',
		kind: 'text',
		content_text: 'text',
		created_by_user_id: 'text',
		anonymous_author_id: 'text',
		anonymous_guest_name: 'text',
		created_by_agent: 'bool',
		anchor_json: 'jsonb',
		is_resolved: 'bool',
		is_deleted: 'bool',
		created_at: 'int8',
		resource_owner_user_id: 'text',
	}),
} as const

const VOCABULARY = (
	'checkout order customer address payment invoice delivery window technician route ' +
	'review step field form button total discount coupon tax shipping status retry error ' +
	'timeout cache session token schedule install survey router modem fiber support ' +
	'summary layout spacing contrast label hint required optional mobile desktop table'
).split(' ')

const REVIEW_REMARKS = [
	'This step reads too long on mobile; split it in two.',
	'The total should include tax before the last step.',
	'Agree, keep the delivery window above the fold.',
	'Use the same label as the order board here.',
	'Can the retry state show how long it waited?',
	'Looks good to me.',
	'The table needs a sticky header past ten rows.',
	'Please align the hint with the field, not the section.',
]

/** One paragraph of seeded prose, a single markdown line so its block text is exact. */
function paragraph(rng: Rng, words: number): string {
	const out: string[] = []
	for (let i = 0; i < words; i++) out.push(VOCABULARY[rng.between(0, VOCABULARY.length)] as string)
	const text = out.join(' ')
	return `${text[0]?.toUpperCase()}${text.slice(1)}.`
}

/** A screenshot-like RGB picture: a header, a sidebar, and cards of grey text bars. */
function screenshot(rng: Rng, width: number, height: number, accent: [number, number, number]): Uint8Array {
	const pixels = new Uint8Array(width * height * 3)
	const fill = (x0: number, y0: number, w: number, h: number, [r, g, b]: [number, number, number]) => {
		for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y++) {
			for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x++) {
				const at = (y * width + x) * 3
				pixels[at] = r
				pixels[at + 1] = g
				pixels[at + 2] = b
			}
		}
	}
	fill(0, 0, width, height, [246, 247, 249])
	fill(0, 0, width, 56, accent)
	const sidebar = Math.min(240, Math.floor(width / 5))
	fill(0, 56, sidebar, height - 56, [229, 231, 235])
	for (let y = 80; y < height - 40; y += 36) fill(16, y, sidebar - 32 - rng.between(0, 60), 12, [156, 163, 175])
	const cardWidth = Math.floor((width - sidebar - 72) / 2)
	for (let y = 80; y < height - 200; y += 220) {
		for (let col = 0; col < 2; col++) {
			const x = sidebar + 24 + col * (cardWidth + 24)
			fill(x, y, cardWidth, 196, [255, 255, 255])
			fill(x, y, cardWidth, 4, accent)
			for (let line = 0; line < 8; line++) {
				fill(x + 16, y + 24 + line * 20, cardWidth - 32 - rng.between(0, cardWidth / 2), 10, [209, 213, 219])
			}
		}
	}
	return png(width, height, pixels)
}

/** A truecolor PNG: one IDAT with filter 0 on every row. */
function png(width: number, height: number, rgb: Uint8Array): Uint8Array {
	const raw = new Uint8Array(height * (width * 3 + 1))
	for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1)
	const chunk = (type: string, data: Uint8Array) => {
		const body = new Uint8Array(4 + data.length)
		body.set(new TextEncoder().encode(type))
		body.set(data, 4)
		const out = new Uint8Array(12 + data.length)
		const view = new DataView(out.buffer)
		view.setUint32(0, data.length)
		out.set(body, 4)
		view.setUint32(8 + data.length, Bun.hash.crc32(body))
		return out
	}
	const header = new Uint8Array(13)
	const view = new DataView(header.buffer)
	view.setUint32(0, width)
	view.setUint32(4, height)
	header.set([8, 2, 0, 0, 0], 8)
	const parts = [
		new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(raw)),
		chunk('IEND', new Uint8Array()),
	]
	return Buffer.concat(parts)
}

type Block = { markdown: string; type: 'heading' | 'paragraph' | 'other'; text: string }

/**
 * The document's blocks: a title, an intro, and a diagram on the first screen; six sections
 * holding the other embeds; bulk sections up to `DOCUMENT_BYTES`; a closing diagram last.
 */
function documentBlocks(rng: Rng, slug: string, mockups: string[], screenshots: string[]): Block[] {
	const mermaid = ['flowchart', 'sequence', 'state', 'class', 'er', 'gantt', 'timeline'].map((name) =>
		readFileSync(join(LOCAL_CORPUS, 'mermaid', `${name}.mmd`), 'utf8').trimEnd(),
	)
	const blocks: Block[] = []
	const heading = (level: number, text: string) =>
		blocks.push({ markdown: `${'#'.repeat(level)} ${text}`, type: 'heading', text })
	const prose = (words: number) => {
		const text = paragraph(rng, words)
		blocks.push({ markdown: text, type: 'paragraph', text })
	}
	const other = (markdown: string) => blocks.push({ markdown, type: 'other', text: '' })
	const fence = (info: string, code: string) => other(`\`\`\`${info}\n${code}\n\`\`\``)

	heading(1, 'Checkout redesign review')
	prose(40)
	fence('mermaid', mermaid[0] as string)
	const embeds = [
		() => fence('mermaid', mermaid[1] as string),
		() => other(`![Checkout screenshot](${screenshots[0]})`),
		() => fence('task-artifact', `/home/dev/project/.openlayer/tasks/${slug}/${mockups[0]}`),
		() => fence('mermaid', mermaid[2] as string),
		() => other(`![Order board screenshot](${screenshots[1]})`),
		() => fence('mermaid', mermaid[3] as string),
		() => fence('task-artifact', `/home/dev/project/.openlayer/tasks/${slug}/${mockups[1]}`),
		() => other(`![Mobile screenshot](${screenshots[2]})`),
		() => fence('mermaid', mermaid[4] as string),
		() => fence('mermaid', mermaid[5] as string),
	]
	for (const [index, embed] of embeds.entries()) {
		heading(2, `Section ${index + 1}`)
		for (let k = rng.between(3, 6); k > 0; k--) prose(rng.between(40, 110))
		embed()
		other(['- Field order', '- Validation copy', '- Empty states', '- Error retry'].join('\n'))
		prose(rng.between(40, 110))
	}
	const bytes = () => blocks.reduce((sum, block) => sum + block.markdown.length + 2, 0)
	for (let section = 1; bytes() < DOCUMENT_BYTES; section++) {
		heading(2, `Notes part ${section}`)
		for (let k = rng.between(4, 9); k > 0; k--) prose(rng.between(30, 120))
		if (section % 7 === 0)
			fence('ts', `export const step${section} = { retries: ${section % 5}, timeoutMs: ${section * 10} }`)
		if (section % 11 === 0)
			other('| Step | Owner | State |\n| --- | --- | --- |\n| Review | Ana | open |\n| Ship | Ben | blocked |')
	}
	heading(2, 'Timeline')
	prose(30)
	fence('mermaid', mermaid[6] as string)
	return blocks
}

/** A V2 block anchor on paragraph `index`, as the web writes it (UTF-16 offsets). */
function blockAnchor(blocks: Block[], index: number) {
	const block = blocks[index] as Block
	const point = (offset: number) => ({
		blockType: 'paragraph',
		blockText: block.text,
		previousBlockText: blocks[index - 1]?.text ?? '',
		nextBlockText: blocks[index + 1]?.text ?? '',
		offset,
	})
	return { v: 2, scope: 'block', selectedText: block.text, start: point(0), end: point(block.text.length) }
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export function buildReviewCorpus(
	rng: Rng,
	task: { id: string; slug: string },
	userId: string,
	now: number,
): ReviewCorpus {
	const mockups: [string, string] = ['mockup-checkout-flow.html', 'mockup-order-board.html']
	const screenshots = ['screenshot-checkout.png', 'screenshot-orders.png', 'screenshot-mobile.png']
	const document = 'checkout-redesign-review.md'
	const blocks = documentBlocks(rng, task.slug, mockups, screenshots)
	const files: [string, Uint8Array][] = [
		[document, new TextEncoder().encode(`${blocks.map((block) => block.markdown).join('\n\n')}\n`)],
		...mockups.map((name): [string, Uint8Array] => [name, readFileSync(join(MOCKUPS, name))]),
		[screenshots[0] as string, screenshot(rng, 1440, 900, [37, 99, 235])],
		[screenshots[1] as string, screenshot(rng, 1280, 800, [16, 185, 129])],
		[screenshots[2] as string, screenshot(rng, 780, 1688, [245, 158, 11])],
	]
	const bodies = new Map<string, Uint8Array>()
	const artifacts = files.map(([fileName, bytes], order) => {
		const id = rng.uuid()
		bodies.set(id, bytes)
		return {
			id,
			task_id: task.id,
			file_name: fileName,
			storage_type: 's3',
			content: '',
			content_hash: sha256(bytes),
			last_updated_at: String(now - order * 60_000),
			is_deleted: 'f',
			resource_owner_user_id: userId,
		}
	})
	const documentId = artifacts[0]?.id ?? ''
	const comments: Row[] = []
	const comment = (fields: Partial<Row>) => {
		const row: Row = {
			id: rng.uuid(),
			artifact_id: documentId,
			task_id: task.id,
			reply_to_comment_id: null,
			kind: 'comment',
			content_text: REVIEW_REMARKS[rng.between(0, REVIEW_REMARKS.length)] as string,
			created_by_user_id: userId,
			anonymous_author_id: null,
			anonymous_guest_name: null,
			created_by_agent: 'f',
			anchor_json: null,
			is_resolved: 'f',
			is_deleted: 'f',
			created_at: String(now - 3_600_000 + comments.length * 1_000),
			resource_owner_user_id: userId,
			...fields,
		}
		comments.push(row)
		return row
	}
	// Threads every few screens through the first part and sparser through the bulk.
	const anchored = blocks.flatMap((block, index) => (block.type === 'paragraph' ? [index] : []))
	for (const index of anchored.filter((_, n) => n % 40 === 3).slice(0, 30)) {
		const root = comment({
			anchor_json: JSON.stringify(blockAnchor(blocks, index)),
			is_resolved: rng.next() < 0.3 ? 't' : 'f',
		})
		for (let k = rng.between(0, 3); k > 0; k--) {
			comment({ reply_to_comment_id: root.id ?? null, created_by_agent: rng.next() < 0.3 ? 't' : 'f' })
		}
	}
	return {
		artifacts,
		comments,
		bodies,
		document,
		mockups,
		screenshots,
		diagrams: blocks.filter((block) => block.markdown.startsWith('```mermaid')).length,
	}
}
